#![cfg(feature = "standard")]

mod support;
use support::Fixture;

#[path = "support/paths.rs"]
mod paths;
use paths::js_path;

#[tokio::test]
async fn http_server_lifecycle_and_streaming() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new().run_entry(&mut runtime, "server.mjs", r#"
        import { Server, serve } from 'tuki:http';
        const manual = new Server({
            hostname: '127.0.0.1', port: 0,
            fetch: () => new Response('manual'),
        });
        equal(manual.listening, false);
        equal(await (await manual.fetch('http://localhost/')).text(), 'manual');
        manual.listen();
        equal(manual.listening, true);
        assert(manual.port > 0);
        equal(await (await fetch(manual.url)).text(), 'manual');
        manual.reload({ fetch: () => new Response('updated') });
        equal(await (await fetch(manual.url)).text(), 'updated');
        await manual.stop();
        equal(manual.listening, false);

        const server = serve({
            port: 0, hostname: '127.0.0.1',
            async fetch(req, server) {
                assert(server.pendingRequests >= 1);
                equal(server.requestIP(req).family, 'IPv4');
                if (new URL(req.url).pathname === '/error') throw new Error('private error');
                if (req.method === 'POST') return new Response(req.body, { headers: { 'x-echo': '1' } });
                return new Response(new ReadableStream({
                    start(c) { c.enqueue(new Uint8Array([65])); c.enqueue(new Uint8Array([66])); c.close(); }
                }));
            },
            error: () => new Response('error', { status: 503 }),
        });
        try {
            const result = await fetch(server.url, { method: 'POST', body: 'hello' });
            equal(result.headers.get('x-echo'), '1');
            equal(await result.text(), 'hello');
            equal(await (await fetch(server.url)).text(), 'AB');
            const error = await fetch(new URL('/error', server.url));
            equal(error.status, 503);
            equal(await error.text(), 'error');
            const head = await fetch(server.url, { method: 'HEAD' });
            equal(head.body, null);
        } finally {
            await server.stop(true);
        }
    "#).await.unwrap();
}

#[tokio::test]
async fn unreferenced_server_does_not_keep_runtime_alive() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "unref.mjs",
            r#"
        import { serve } from 'tuki:http';
        serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') }).unref();
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn http_server_namespace_and_unref_shutdown() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "namespace.mjs",
            r#"
        import { serve } from 'tuki:http';
        let denied = false;
        try { await import('tuki:http/ops'); } catch { denied = true; }
        assert(denied);
        const server = serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
        server.unref();
        await server.stop(true);
        equal(server.listening, false);
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn concurrent_http_requests_keep_async_contexts_isolated() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "context.mjs",
            r#"
        import { serve } from 'tuki:http';
        import { AsyncLocalStorage } from 'node:async_hooks';
        const serverContext = new AsyncLocalStorage();
        const clientContext = new AsyncLocalStorage();
        const server = serve({
            port: 0, hostname: '127.0.0.1',
            fetch(req) {
                const path = new URL(req.url).pathname;
                equal(serverContext.getStore(), undefined);
                return serverContext.run(path, async () => {
                    await new Promise(resolve => setTimeout(resolve, path === '/a' ? 10 : 1));
                    equal(serverContext.getStore(), path);
                    return new Response(serverContext.getStore());
                });
            },
        });
        try {
            await Promise.all(['/a', '/b'].map(path => clientContext.run(path, async () => {
                const response = await fetch(new URL(path, server.url));
                equal(clientContext.getStore(), path);
                equal(await response.text(), path);
                equal(clientContext.getStore(), path);
            })));
            equal(serverContext.getStore(), undefined);
            equal(clientContext.getStore(), undefined);
        } finally {
            await server.stop(true);
        }
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn http_server_fixed_bodies_and_stream_fallback() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "fixed.mjs",
            r#"
        import { serve } from 'tuki:http';
        let sent, clone;
        const server = serve({
            port: 0, hostname: '127.0.0.1',
            fetch(req) {
                const path = new URL(req.url).pathname;
                if (path === '/empty') return new Response('');
                if (path === '/null') return new Response(null, { status: 204 });
                if (path === '/bytes') {
                    const bytes = new Uint8Array([0, 65, 66, 255]);
                    sent = new Response(bytes.subarray(1, 3));
                    clone = sent.clone();
                    bytes.fill(0);
                    return sent;
                }
                if (path === '/stream') {
                    const response = new Response('stream');
                    void response.body;
                    return response;
                }
                if (path === '/blob') return new Response(new Blob(['blob']));
                return new Response('héllo');
            },
        });
        try {
            const text = await fetch(server.url);
            equal(text.headers.get('content-length'), '6');
            equal(await text.text(), 'héllo');
            const bytes = await fetch(new URL('/bytes', server.url));
            equal(await bytes.text(), 'AB');
            equal(sent.bodyUsed, true);
            equal(await clone.text(), 'AB');
            let rejected = false;
            try { await sent.text(); } catch { rejected = true; }
            assert(rejected);
            const empty = await fetch(new URL('/empty', server.url));
            equal(await empty.text(), '');
            equal((await fetch(new URL('/null', server.url))).status, 204);
            equal(await (await fetch(new URL('/stream', server.url))).text(), 'stream');
            equal(await (await fetch(new URL('/blob', server.url))).text(), 'blob');
            equal((await fetch(server.url, { method: 'HEAD' })).body, null);
        } finally {
            await server.stop(true);
        }
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn http_server_batched_sync_async_and_thenable_responses() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "batched.mjs",
            r#"
        import { serve } from 'tuki:http';
        import { AsyncLocalStorage } from 'node:async_hooks';
        const context = new AsyncLocalStorage();
        let saved;
        const server = serve({
            port: 0, hostname: '127.0.0.1',
            fetch(req) {
                equal(context.getStore(), undefined);
                const path = new URL(req.url).pathname;
                context.enterWith(path);
                if (path === '/error') throw new Error('sync error');
                if (path === '/invalid') return {};
                if (path === '/async') return Promise.resolve(new Response('async'));
                if (path === '/thenable') {
                    const response = new Response('unused');
                    response.then = resolve => resolve(new Response('thenable'));
                    return response;
                }
                if (path === '/signal') {
                    equal(req.signal, req.signal);
                    equal(req.signal.aborted, false);
                    equal(req.clone().signal.aborted, false);
                }
                if (path === '/late') saved = req;
                return new Response(path);
            },
            error: () => new Response('recovered', { status: 503 }),
        });
        try {
            const paths = ['/a', '/b', '/async', '/thenable', '/error', '/invalid', '/signal', '/late'];
            const responses = await Promise.all(paths.map(path => fetch(new URL(path, server.url))));
            const texts = await Promise.all(responses.map(response => response.text()));
            equal(texts.join(','), '/a,/b,async,thenable,recovered,recovered,/signal,/late');
            equal(responses[4].status, 503);
            equal(responses[5].status, 503);
            equal(saved.signal, saved.signal);
            equal(saved.signal.aborted, false);
            equal(context.getStore(), undefined);
        } finally {
            await server.stop(true);
        }
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn http_server_lazy_request_metadata_survives_response() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "lazy-metadata.mjs",
            r#"
        import { serve } from 'tuki:http';
        const saved = [];
        const server = serve({
            hostname: '127.0.0.1', port: 0,
            fetch(req, server) {
                saved.push(req);
                if (new URL(req.url).pathname === '/eager') {
                    equal(req.headers.get('x-test'), 'eager');
                    equal(req.headers, req.headers);
                    equal(req.clone().headers.get('x-test'), 'eager');
                    equal(server.requestIP(req).family, 'IPv4');
                }
                return new Response('ok');
            },
        });
        try {
            const requests = Array.from({ length: 40 }, (_, i) =>
                fetch(new URL('/' + i, server.url), { headers: { 'x-test': String(i) } }));
            const responses = await Promise.all(requests);
            for (const response of responses) equal(await response.text(), 'ok');
            equal(saved.length, 40);
            for (const req of saved) {
                const expected = new URL(req.url).pathname.slice(1);
                equal(req.headers.get('x-test'), expected);
                equal(req.headers, req.headers);
                equal(new Request(req).headers.get('x-test'), expected);
                equal(req.clone().headers.get('x-test'), expected);
                equal(server.requestIP(req).family, 'IPv4');
                assert(server.requestIP(req).port > 0);
                let immutable = false;
                try { req.headers.set('x-test', 'changed'); } catch { immutable = true; }
                assert(immutable);
            }
            equal(await (await fetch(new URL('/eager', server.url), {
                headers: { 'x-test': 'eager' },
            })).text(), 'ok');
            equal(server.requestIP(new Request(server.url)), null);
        } finally {
            await server.stop(true);
        }
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn http_server_runs_on_a_multi_threaded_host_runtime() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "multi-thread.mjs",
            r#"
        import { serve } from 'tuki:http';
        const server = serve({
            hostname: '127.0.0.1', port: 0,
            fetch: (request) => new Response(new URL(request.url).pathname),
        });
        try {
            const responses = await Promise.all(
                Array.from({ length: 20 }, (_, i) => fetch(new URL('/' + i, server.url))),
            );
            for (let i = 0; i < responses.length; i++) {
                equal(await responses[i].text(), '/' + i);
            }
        } finally {
            await server.stop(true);
        }
    "#,
        )
        .await
        .unwrap();
}

// Connections run on a separate I/O runtime when the host runtime is single-threaded.
// Dropping the Tuki runtime must still close them and release the listener, even while
// a request waits for JavaScript that no longer runs.
#[tokio::test]
async fn dropping_a_runtime_closes_its_server_connections() {
    use std::{
        io::{ErrorKind, Read, Write},
        net::{TcpListener, TcpStream},
        time::{Duration, Instant},
    };

    let fixture = Fixture::new();
    let port_file = fixture.path("port");
    let mut runtime = tuki_runtime::builder().build().unwrap();

    fixture
        .run_entry(
            &mut runtime,
            "pending.mjs",
            &format!(
                r#"
        import {{ writeFileSync }} from 'node:fs';
        import {{ serve }} from 'tuki:http';
        const server = serve({{
            hostname: '127.0.0.1', port: 0,
            fetch: () => new Promise(() => {{}}),
        }});
        server.unref();
        writeFileSync({}, String(server.port));
    "#,
                js_path(&port_file),
            ),
        )
        .await
        .unwrap();

    let port: u16 = std::fs::read_to_string(&port_file)
        .unwrap()
        .parse()
        .unwrap();
    let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();

    client
        .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
        .unwrap();
    client
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    drop(runtime);

    let mut buffer = [0; 1024];

    loop {
        match client.read(&mut buffer) {
            Ok(0) => break,
            Ok(_) => continue,
            Err(error) if error.kind() == ErrorKind::ConnectionReset => break,
            Err(error) => panic!("The connection stayed open: {error}"),
        }
    }

    let deadline = Instant::now() + Duration::from_secs(5);

    while TcpListener::bind(("127.0.0.1", port)).is_err() {
        assert!(Instant::now() < deadline, "The listener was not released");
        std::thread::sleep(Duration::from_millis(10));
    }
}
