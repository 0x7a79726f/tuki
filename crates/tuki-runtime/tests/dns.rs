#![cfg(feature = "standard")]

mod support;
use support::Fixture;
use tokio::net::UdpSocket;

// A deterministic DNS server on loopback. It supplies real wire records, so
// these tests exercise the parser, transport, cancellation and JS adapters.
async fn fixture_server() -> (u16, tokio::task::JoinHandle<()>) {
    let socket = UdpSocket::bind(("127.0.0.1", 0)).await.unwrap();
    let port = socket.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        let mut bytes = [0u8; 512];
        loop {
            let (size, from) = socket.recv_from(&mut bytes).await.unwrap();
            let request = &bytes[..size];
            if size < 17 {
                continue;
            }
            let ty = u16::from_be_bytes([request[size - 4], request[size - 3]]);
            // Leave the cancellation case unanswered.
            if request.get(13..19) == Some(b"cancel".as_slice()) {
                continue;
            }
            let mut response = request.to_vec();
            response[2] = 0x81;
            response[3] = 0x80;
            if request.get(13..20) == Some(b"missing".as_slice()) {
                response[3] = 0x83;
                socket.send_to(&response, from).await.unwrap();
                continue;
            }
            let records: Vec<(u16, Vec<u8>)> = match ty {
                1 => vec![(1, vec![192, 0, 2, 1])],
                28 => vec![(
                    28,
                    vec![0x20, 1, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
                )],
                2 | 5 | 12 => vec![(ty, vec![4, b'h', b'o', b's', b't', 0xc0, 0x0c])],
                15 => vec![(15, vec![0, 10, 4, b'm', b'a', b'i', b'l', 0xc0, 0x0c])],
                16 => vec![(16, vec![3, b'f', b'o', b'o', 3, b'b', b'a', b'r'])],
                33 => vec![(
                    33,
                    vec![0, 1, 0, 2, 0, 80, 4, b'h', b'o', b's', b't', 0xc0, 0x0c],
                )],
                35 => vec![(
                    35,
                    vec![0, 1, 0, 2, 1, b'u', 3, b's', b'i', b'p', 0, 0xc0, 0x0c],
                )],
                257 => vec![(257, vec![0, 5, b'i', b's', b's', b'u', b'e', b'c', b'a'])],
                52 => vec![(52, vec![3, 1, 1, 0xaa, 0xbb])],
                6 => {
                    let mut soa = vec![0xc0, 0x0c, 0xc0, 0x0c];
                    for value in [1u32, 2, 3, 4, 5] {
                        soa.extend(value.to_be_bytes());
                    }
                    vec![(6, soa)]
                }
                255 => vec![(1, vec![192, 0, 2, 1]), (16, vec![3, b'f', b'o', b'o'])],
                _ => vec![],
            };
            response[6..8].copy_from_slice(&(records.len() as u16).to_be_bytes());
            for (kind, data) in records {
                response.extend([0xc0, 0x0c]);
                response.extend(kind.to_be_bytes());
                response.extend([0, 1]);
                response.extend(60u32.to_be_bytes());
                response.extend((data.len() as u16).to_be_bytes());
                response.extend(data);
            }
            socket.send_to(&response, from).await.unwrap();
        }
    });
    (port, task)
}

#[tokio::test]
async fn dns_callback_promises_resolver_records_and_cancellation() {
    let (port, task) = fixture_server().await;
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let script = r#"
        import dns from 'node:dns';
        import promises, { Resolver } from 'node:dns/promises';
        import { createRequire } from 'node:module';
        import { promisify } from 'node:util';
        import { AsyncLocalStorage } from 'node:async_hooks';
        const require = createRequire(import.meta.url);
        equal(require('dns').lookup, dns.lookup);
        equal(dns.promises.lookup, promises.lookup);
        const local = await promises.lookup('127.0.0.1');
        equal(local.address, '127.0.0.1');
        equal(local.family, 4);
        equal((await promisify(dns.lookup)('127.0.0.1')).family, 4);
        const list = await promises.lookup('localhost', { all: true, order: 'ipv4first' });
        assert(list.length > 0);
        const orig = dns.getServers();
        const server = '127.0.0.1:__PORT__';
        dns.setServers([server]);
        equal(promises.getServers()[0], server);
        const resolver = new Resolver({ timeout: 1000, tries: 1 });
        resolver.setServers([server]);
        const callbackResolver = new dns.Resolver({ timeout: 1000, tries: 1 });
        callbackResolver.setServers([server]);
        try {
            equal((await promises.resolve4('example.test'))[0], '192.0.2.1');
            const a = (await resolver.resolve4('example.test', { ttl: true }))[0];
            equal(a.address, '192.0.2.1');
            equal(a.ttl, 60);
            equal((await resolver.resolve6('example.test'))[0], '2001:db8::1');
            equal((await resolver.resolveMx('example.test'))[0].exchange, 'mail.example.test');
            equal((await resolver.resolveTxt('example.test'))[0].join(''), 'foobar');
            equal((await resolver.resolveCaa('example.test'))[0].issue, 'ca');
            equal((await resolver.resolveSrv('example.test'))[0].port, 80);
            equal((await resolver.resolveNaptr('example.test'))[0].service, 'sip');
            equal((await resolver.resolveSoa('example.test')).minttl, 5);
            equal((await resolver.resolveNs('example.test'))[0], 'host.example.test');
            equal((await resolver.resolveCname('example.test'))[0], 'host.example.test');
            equal((await resolver.resolvePtr('example.test'))[0], 'host.example.test');
            equal((await resolver.reverse('192.0.2.1'))[0], 'host.1.2.0.192.in-addr.arpa');
            const tlsa = (await resolver.resolveTlsa('example.test'))[0];
            equal(tlsa.certUsage, 3);
            equal(new Uint8Array(tlsa.data)[0], 0xaa);
            equal((await resolver.resolveAny('example.test')).length, 2);
            const als = new AsyncLocalStorage();
            await Promise.all(Array.from({length: 16}, (_,id) => als.run(id, () => new Promise((resolve,reject) => {
                callbackResolver.resolve4('example.test', { ttl: true }, (error, value) => {
                    try {
                        if (error) throw error;
                        equal(als.getStore(),id);
                        equal(value[0].ttl,60);
                        resolve();
                    } catch (e) { reject(e); }
                });
            }))));
            equal(als.getStore(), undefined);
            let missing;
            try { await resolver.resolve4('missing.test'); } catch (e) { missing=e; }
            equal(missing.code,'ENOTFOUND');
            const pending = resolver.resolve4('cancel.test');
            resolver.cancel();
            let cancelled;
            try { await pending; } catch (e) { cancelled=e; }
            equal(cancelled.code,'ECANCELLED');
            dns.setDefaultResultOrder('ipv6first');
            equal(promises.getDefaultResultOrder(),'ipv6first');
            dns.setDefaultResultOrder('verbatim');
        } finally {
            dns.setServers(orig);
        }
    "#.replace("__PORT__", &port.to_string());
    let result = Fixture::new()
        .run_entry(&mut runtime, "dns.mjs", &script)
        .await;
    task.abort();
    result.unwrap();
}

#[tokio::test]
async fn dns_prefetch_is_consumed_by_tcp_and_runtime_local() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new().run_entry(&mut runtime, "cache.mjs", r#"
        import { prefetch, getCacheStats } from 'node:dns/tuki';
        import { listen, connect } from 'tuki:tcp';
        const server = listen({ hostname:'127.0.0.1', port:0,
            socket:{open(socket){socket.end('ok');}} });
        try {
            const before = getCacheStats();
            equal(prefetch('localhost',server.port),undefined);
            const done = Promise.withResolvers();
            await connect({ hostname:'localhost',port:server.port,
                socket:{close(){done.resolve();},error(socket,error){done.reject(error);}} });
            await done.promise;
            const stats=getCacheStats();
            equal(stats.cacheMisses-before.cacheMisses,1);
            assert(stats.cacheHitsCompleted+stats.cacheHitsInflight>=1);
            equal(stats.totalCount,stats.cacheHitsCompleted+stats.cacheHitsInflight+stats.cacheMisses);
        } finally { await server.stop(true); }
    "#).await.unwrap();
    let mut other = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut other,
            "isolated.mjs",
            r#"
        import { getCacheStats } from 'node:dns/tuki';
        equal(getCacheStats().size,0);
        equal(getCacheStats().totalCount,0);
    "#,
        )
        .await
        .unwrap();
}
