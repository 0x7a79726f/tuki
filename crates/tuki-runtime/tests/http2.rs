#![cfg(feature = "standard")]

mod support;
use support::Fixture;

#[tokio::test]
async fn tuki_http_versions_and_tls_negotiation() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let source = r#"
        import { serve, Server } from 'tuki:http';
        import http from 'node:http';
        import https from 'node:https';
        import http2 from 'node:http2';
        import { once } from 'node:events';

        const ca = __CA__;
        const cert = __CERT__;
        const key = __KEY__;
        function request1(api, url, options = {}) {
            return new Promise((resolve, reject) => {
                const req = api.get(url, { ...options, agent: false }, res => {
                    const chunks = [];
                    res.on('data', chunk => chunks.push(chunk));
                    res.on('end', () => resolve(Buffer.concat(chunks).toString()));
                    res.on('error', reject);
                });
                req.on('error', reject);
            });
        }
        async function request2(url, options = {}) {
            const client = http2.connect(url, options);
            try {
                await once(client, 'connect');
                const result = await new Promise((resolve, reject) => {
                    const req = client.request({ ':path': '/h2' });
                    const chunks = [];
                    req.on('response', headers => equal(headers[':status'], 200));
                    req.on('data', chunk => chunks.push(chunk));
                    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
                    req.on('error', reject);
                    req.end();
                });
                return result;
            } finally {
                const done = once(client, 'close');
                client.close();
                await done;
            }
        }
        const h2 = new Server({ version: 2, hostname: '127.0.0.1', port: 0,
            fetch: req => new Response(new URL(req.url).pathname) }).listen();
        try {
            equal(h2.version, 2);
            equal(await request2(h2.url.href), '/h2');
        } finally { await h2.stop(true); }

        const auto = serve({ version: 'auto', hostname: '127.0.0.1', port: 0,
            tls: { cert, key }, fetch: req => new Response(new URL(req.url).pathname) });
        try {
            equal(auto.version, 'auto');
            equal(await request1(https, auto.url.href + 'h1', { ca }), '/h1');
            equal(await request2(auto.url.href, { ca }), '/h2');
        } finally { await auto.stop(true); }

        const secure = https.createServer({ cert, key }, (req, res) => res.end(req.url));
        await new Promise(resolve => secure.listen(0, '127.0.0.1', resolve));
        try {
            equal(await request1(https, 'https://127.0.0.1:' + secure.address().port + '/secure', { ca }), '/secure');
        } finally { await new Promise(resolve => secure.close(resolve)); }
    "#;
    let source = source
        .replace(
            "__CA__",
            &format!("{:?}", include_str!("tls-fixtures/ca.pem")),
        )
        .replace(
            "__CERT__",
            &format!("{:?}", include_str!("tls-fixtures/server.pem")),
        )
        .replace(
            "__KEY__",
            &format!("{:?}", include_str!("tls-fixtures/server-key.pem")),
        );
    Fixture::new()
        .run_entry(&mut runtime, "http-versions.mjs", &source)
        .await
        .unwrap();
}
