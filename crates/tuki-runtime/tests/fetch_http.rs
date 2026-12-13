#![cfg(feature = "standard")]

mod support;

use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    thread,
    time::Duration,
};
use support::Fixture;

fn request_head(socket: &mut TcpStream) -> String {
    socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
    let mut bytes = Vec::new();
    let mut byte = [0; 1];
    while !bytes.ends_with(b"\r\n\r\n") {
        socket.read_exact(&mut byte).unwrap();
        bytes.push(byte[0]);
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

#[tokio::test]
async fn fetch_redirect_headers_and_streaming_body() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let head = request_head(&mut socket);
        assert!(head.starts_with("GET /redirect "));
        socket.write_all(b"HTTP/1.1 302 Found\r\nLocation: /data\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        drop(socket);
        let (mut socket, _) = listener.accept().unwrap();
        let head = request_head(&mut socket);
        assert!(head.starts_with("GET /data "));
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhe").unwrap();
        thread::sleep(Duration::from_millis(30));
        socket.write_all(b"llo").unwrap();
    });
    let source = format!(r#"
        const response = await fetch('http://{addr}/redirect');
        equal(response.status, 200);
        equal(response.statusText, 'OK');
        equal(response.redirected, true);
        equal(response.url, 'http://{addr}/data');
        equal(response.type, 'basic');
        equal(response.headers.getSetCookie().length, 2);
        equal(response.bodyUsed, false);
        equal(await response.text(), 'hello');
        equal(response.bodyUsed, true);
        let immutable = false;
        try {{ response.headers.set('x', '1'); }} catch {{ immutable = true; }}
        equal(immutable, true);
    "#);
    Fixture::new().run_entry(&mut tuki_runtime::builder().build().unwrap(), "fetch.mjs", &source).await.unwrap();
    server.join().unwrap();
}

#[tokio::test]
async fn fetch_abort_before_and_after_headers() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        request_head(&mut socket);
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n").unwrap();
        thread::sleep(Duration::from_millis(100));
    });
    let source = format!(r#"
        const first = new AbortController();
        const reason = new Error('before');
        first.abort(reason);
        try {{ await fetch('http://{addr}/', {{ signal: first.signal }}); throw 0; }}
        catch (error) {{ equal(error, reason); }}
        const second = new AbortController();
        const response = await fetch('http://{addr}/', {{ signal: second.signal }});
        const pending = response.text();
        const after = new Error('after');
        second.abort(after);
        try {{ await pending; throw 0; }} catch (error) {{ equal(error, after); }}
    "#);
    Fixture::new().run_entry(&mut tuki_runtime::builder().build().unwrap(), "abort.mjs", &source).await.unwrap();
    server.join().unwrap();
}
