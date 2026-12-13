#![cfg(feature = "standard")]

mod support;
use support::Fixture;

fn script(source: &str) -> String {
    source
        .replace("__CA__", include_str!("tls-fixtures/ca.pem"))
        .replace("__CERT__", include_str!("tls-fixtures/server.pem"))
        .replace("__KEY__", include_str!("tls-fixtures/server-key.pem"))
        .replace("__CLIENT_CERT__", include_str!("tls-fixtures/client.pem"))
        .replace(
            "__CLIENT_KEY__",
            include_str!("tls-fixtures/client-key.pem"),
        )
}

#[tokio::test]
async fn tcp_tls_verified_echo_and_failed_handshakes() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let code = script(
        r#"
        import { listen,connect } from 'tuki:tcp';
        import { AsyncLocalStorage } from 'node:async_hooks';
        const ca=`__CA__`, cert=`__CERT__`, key=`__KEY__`;
        const als=new AsyncLocalStorage();
        let opened=0;
        const server=als.run('server',()=>listen({
            hostname:'127.0.0.1',port:0,tls:{key,cert,ALPNProtocols:['tuki']},
            socket:{
                open(socket){equal(als.getStore(),'server');assert(socket.encrypted);opened++;},
                data(socket,bytes){socket.end(bytes);}
            }
        }));
        try {
            let denied=0;
            for (const tls of [true,{ca,servername:'wrong.test'}]) {
                try {await connect({hostname:'127.0.0.1',port:server.port,tls});}
                catch {denied++;}
            }
            equal(denied,2);
            equal(opened,0);
            const result=Promise.withResolvers();
            const received=[];
            await als.run('client',()=>connect({
                hostname:'127.0.0.1',port:server.port,tls:{ca,ALPNProtocols:['tuki']},
                socket:{
                    open(socket){assert(socket.encrypted);assert(socket.authorized);equal(socket.alpnProtocol,'tuki');equal(als.getStore(),'client');socket.end('hello');},
                    data(socket,bytes){equal(als.getStore(),'client');for(const b of bytes)received.push(b);},
                    close(socket,error){if(error)result.reject(error);else result.resolve();}
                }
            }));
            await result.promise;
            equal(new TextDecoder().decode(new Uint8Array(received)),'hello');
            equal(opened,1);
        } finally {await server.stop(true);}
        let denied=false;
        try {await import('tuki:tls/private');}catch {denied=true;}
        assert(denied);
    "#,
    );
    Fixture::new()
        .run_entry(&mut runtime, "tcp-tls.mjs", &code)
        .await
        .unwrap();
}

#[tokio::test]
async fn https_and_fetch_tls_options() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let code = script(
        r#"
        import { serve } from 'tuki:http';
        const ca=`__CA__`,cert=`__CERT__`,key=`__KEY__`;
        const server=serve({
            hostname:'127.0.0.1',port:0,tls:{cert,key},
            fetch(req){return new Response(req.url);}
        });
        try {
            equal(server.protocol,'https');
            assert(server.url.href.startsWith('https://'));
            const url='https://127.0.0.1:'+server.port+'/hello';
            let rejected=false;
            try {await fetch(url);}catch {rejected=true;}
            assert(rejected);
            const response=await fetch(url,{tls:{ca}});
            equal(await response.text(),url);
            const unverified=await fetch(url,{tls:{rejectUnauthorized:false}});
            equal(await unverified.text(),url);
            // The permissive request must not change the ordinary fetch pool.
            rejected=false;
            try {await fetch(url);}catch {rejected=true;}
            assert(rejected);
        }finally{await server.stop(true);}
    "#,
    );
    Fixture::new()
        .run_entry(&mut runtime, "https.mjs", &code)
        .await
        .unwrap();
}

#[tokio::test]
async fn node_tls_mutual_auth_and_metadata() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let code = script(
        r#"
        import tls,{TLSSocket,Server} from 'node:tls';
        import { Socket,Server as NetServer } from 'node:net';
        import { once } from 'node:events';
        import { Buffer } from 'node:buffer';
        const ca=`__CA__`,cert=`__CERT__`,key=`__KEY__`;
        const clientCert=`__CLIENT_CERT__`,clientKey=`__CLIENT_KEY__`;
        const server=tls.createServer({ca,cert,key,requestCert:true,ALPNProtocols:['tuki']},socket=>{
            assert(socket instanceof TLSSocket);
            assert(socket instanceof Socket);
            assert(socket.authorized);
            socket.on('data',data=>socket.end(data));
        });
        assert(server instanceof Server);
        assert(server instanceof NetServer);
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        // A cache miss may explicitly supply null instead of omitting session.
        const socket=tls.connect({host:'127.0.0.1',port:server.address().port,ca,cert:clientCert,key:clientKey,ALPNProtocols:['tuki'],session:null});
        const chunks=[];
        socket.on('data',bytes=>chunks.push(bytes));
        const closed=once(socket,'close');
        socket.write('pre-handshake');
        await once(socket,'secureConnect');
        assert(socket.authorized);
        equal(socket.alpnProtocol,'tuki');
        assert(socket.getProtocol()==='TLSv1.3'||socket.getProtocol()==='TLSv1.2');
        assert(socket.getPeerCertificate().raw.length>0);
        socket.end();
        await closed;
        equal(Buffer.concat(chunks).toString(),'pre-handshake');
        let rejected=false;
        try { tls.connect({host:'127.0.0.1',port:server.address().port,session:Buffer.from([1,2,3])}); }
        catch(error) { rejected=String(error).includes('Unsupported TLS option: session'); }
        assert(rejected);
        await new Promise(resolve=>server.close(resolve));
    "#,
    );
    Fixture::new()
        .run_entry(&mut runtime, "node-tls.mjs", &code)
        .await
        .unwrap();
}

#[tokio::test]
async fn udp_rejects_stream_tls() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "udp-tls.mjs",
            r#"
        import { udpSocket } from 'tuki:udp';
        let rejected=false;
        try {await udpSocket({tls:true});}catch(e){rejected=String(e).includes('DTLS');}
        assert(rejected);
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn tls_handshake_does_not_block_other_clients_and_flushes_large_writes() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let code = script(
        r#"
        import { listen, connect } from 'tuki:tcp';
        const ca=`__CA__`,cert=`__CERT__`,key=`__KEY__`;
        let received=0;
        const server=listen({hostname:'127.0.0.1',port:0,tls:{cert,key,handshakeTimeout:10000},
            socket:{
                open(socket){socket.pause();setTimeout(()=>socket.resume(),5);},
                data(socket,bytes){for(const byte of bytes)equal(byte,42);received+=bytes.length;},
                end(socket){socket.end(String(received));}
            }});
        // This peer never starts a TLS handshake.
        const stalled=await connect({hostname:'127.0.0.1',port:server.port});
        try{
            const done=Promise.withResolvers();
            const chunks=[];
            await connect({hostname:'127.0.0.1',port:server.port,tls:{ca},
                socket:{
                    open(socket){socket.end(new Uint8Array(512*1024).fill(42));},
                    data(socket,bytes){for(const b of bytes)chunks.push(b);},
                    close(socket,error){if(error)done.reject(error);else done.resolve();}
                }});
            await done.promise;
            equal(received,512*1024);
            equal(new TextDecoder().decode(new Uint8Array(chunks)),String(received));
        }finally{stalled.terminate();await server.stop(true);}
    "#,
    );
    Fixture::new()
        .run_entry(&mut runtime, "tls-pressure.mjs", &code)
        .await
        .unwrap();
}

#[tokio::test]
async fn node_starttls_reuses_connection_and_flushes_negotiation() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let code = script(
        r#"
        import net from 'node:net';
        import tls from 'node:tls';
        import { once } from 'node:events';
        import { Buffer } from 'node:buffer';
        import { AsyncLocalStorage } from 'node:async_hooks';
        const ca=`__CA__`,cert=`__CERT__`,key=`__KEY__`;
        const als=new AsyncLocalStorage();
        const result=Promise.withResolvers();
        let accepted=0;
        const server=net.createServer(raw=>{
            accepted++;
            const remote=raw.remotePort;
            raw.once('data',bytes=>{
                try {
                    equal(bytes.toString(),'STARTTLS');
                    // Intentionally upgrade before the plaintext write callback:
                    // the 'S' response must be flushed ahead of TLS records.
                    raw.write('S');
                    const secure=new tls.TLSSocket(raw,{isServer:true,cert,key});
                    secure.on('error',result.reject);
                    secure.on('secure',()=>equal(secure.remotePort,remote));
                    secure.on('data',bytes=>secure.end(bytes));
                } catch(error){result.reject(error);raw.destroy();}
            });
        });
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        const raw=net.connect(server.address().port,'127.0.0.1');
        await once(raw,'connect');
        const local=raw.localPort;
        const reply=once(raw,'data');
        raw.write('STARTTLS');
        const [bytes]=await reply;
        equal(bytes.toString(),'S');
        // A read is already in flight by the time the client upgrades.
        raw.read(0);
        const secure=als.run('upgrade',()=>tls.connect({socket:raw,servername:'localhost',ca},()=>{
            equal(als.getStore(),'upgrade');
        }));
        secure.on('error',result.reject);
        const closed=once(secure,'close');
        const rawClosed=once(raw,'close');
        const chunks=[];
        secure.on('data',bytes=>chunks.push(bytes));
        secure.write('encrypted data');
        await once(secure,'secureConnect');
        assert(secure.authorized);
        equal(secure.localPort,local);
        equal(accepted,1);
        let refused=false;
        try {raw.write('plaintext after upgrade');}catch(e){refused=e.code==='ERR_INVALID_STATE';}
        assert(refused);
        secure.end();
        await Promise.race([closed,result.promise]);
        await rawClosed;
        equal(Buffer.concat(chunks).toString(),'encrypted data');
        await new Promise(resolve=>server.close(resolve));
    "#,
    );
    Fixture::new()
        .run_entry(&mut runtime, "starttls.mjs", &code)
        .await
        .unwrap();
}

#[tokio::test]
async fn node_starttls_failure_closes_original_socket() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let code = script(
        r#"
        import net from 'node:net';
        import tls from 'node:tls';
        import { once } from 'node:events';
        const cert=`__CERT__`,key=`__KEY__`;
        const server=net.createServer(raw=>{
            const secure=new tls.TLSSocket(raw,{isServer:true,cert,key});
            secure.on('error',()=>{});
        });
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        const raw=net.connect(server.address().port,'127.0.0.1');
        await once(raw,'connect');
        const rawClosed=once(raw,'close');
        const secure=tls.connect({socket:raw,servername:'localhost'});
        const failure=new Promise(resolve=>secure.once('error',resolve));
        const closed=new Promise(resolve=>secure.once('close',resolve));
        assert(await failure);
        await closed;
        await rawClosed;
        assert(raw.destroyed);
        await new Promise(resolve=>server.close(resolve));
    "#,
    );
    Fixture::new()
        .run_entry(&mut runtime, "starttls-failure.mjs", &code)
        .await
        .unwrap();
}

#[tokio::test]
async fn node_starttls_replays_buffered_client_hello() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let code = script(
        r#"
        import net from 'node:net';
        import tls from 'node:tls';
        import { once } from 'node:events';
        import { Buffer } from 'node:buffer';
        const ca=`__CA__`,cert=`__CERT__`,key=`__KEY__`;
        let buffered=0;
        const server=net.createServer(raw=>{
            raw.once('data',bytes=>{
                equal(bytes.toString(),'STARTTLS');
                raw.pause();
                raw.write('S',()=>{
                    raw.once('readable',()=>{
                        // The plaintext stream has read the ClientHello, but has
                        // not delivered those bytes to a data listener.
                        buffered=raw.readableLength;
                        assert(buffered>0);
                        const secure=new tls.TLSSocket(raw,{isServer:true,cert,key});
                        secure.on('data',bytes=>secure.end(bytes));
                    });
                });
            });
        });
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        const raw=net.connect(server.address().port,'127.0.0.1');
        await once(raw,'connect');
        const response=once(raw,'data');
        raw.write('STARTTLS');
        equal((await response)[0].toString(),'S');
        const secure=tls.connect({socket:raw,servername:'localhost',ca});
        const chunks=[];
        secure.on('data',bytes=>chunks.push(bytes));
        const closed=once(secure,'close');
        await once(secure,'secureConnect');
        secure.end('buffered ClientHello');
        await closed;
        assert(buffered>0);
        equal(Buffer.concat(chunks).toString(),'buffered ClientHello');
        await new Promise(resolve=>server.close(resolve));
    "#,
    );
    Fixture::new()
        .run_entry(&mut runtime, "starttls-buffered.mjs", &code)
        .await
        .unwrap();
}

#[tokio::test]
async fn node_starttls_cancel_handshake_through_original_socket() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "starttls-cancel.mjs",
            r#"
        import net from 'node:net';
        import tls from 'node:tls';
        import { once } from 'node:events';
        // Peer intentionally never sends a TLS response.
        const server=net.createServer(raw=>raw.resume());
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        const raw=net.connect(server.address().port,'127.0.0.1');
        await once(raw,'connect');
        const secure=tls.connect({socket:raw,servername:'localhost',handshakeTimeout:30000});
        const rawClosed=once(raw,'close');
        const closed=once(secure,'close');
        setTimeout(()=>raw.destroy(),10);
        await closed;
        await rawClosed;
        assert(secure.destroyed);
        await new Promise(resolve=>server.close(resolve));
    "#,
        )
        .await
        .unwrap();
}
