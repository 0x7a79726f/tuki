#![cfg(feature = "standard")]

mod support;
use support::Fixture;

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
