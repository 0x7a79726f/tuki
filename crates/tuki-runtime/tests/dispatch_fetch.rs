#![cfg(feature = "standard")]

mod support;
use support::Fixture;
use tuki_runtime::http::{Request, StatusCode};

#[tokio::test]
async fn embedded_fetch_reuses_module_and_awaits_async_work() {
    let fixture = Fixture::new();
    let entry = fixture.write("worker.mjs", r#"
        let count = await Promise.resolve(0);
        process.on('exit', () => { throw new Error('unexpected exit'); });
        export default {
            prefix: 'worker',
            async fetch(req) {
                await new Promise(resolve => setTimeout(resolve, 1).unref());
                count++;
                return new Response(this.prefix + ':' + count + ':' + req.method + ':' +
                    new URL(req.url).pathname + ':' + req.headers.get('x-test') + ':' + await req.text(),
                    { status: 201, headers: [['set-cookie', 'a=1'], ['set-cookie', 'b=2']] });
            },
        };
    "#);
    let mut runtime = tuki_runtime::builder().build().unwrap();
    runtime
        .load_main_module(entry.to_str().unwrap())
        .await
        .unwrap();
    for count in 1..=2 {
        let req = Request::builder()
            .method("POST")
            .uri("https://example.test/hello")
            .header("x-test", "yes")
            .body(b"hello".to_vec())
            .unwrap();
        let res = runtime.dispatch_fetch(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        assert_eq!(res.headers().get_all("set-cookie").iter().count(), 2);
        assert_eq!(
            res.body(),
            format!("worker:{count}:POST:/hello:yes:hello").as_bytes()
        );
        runtime.run_gc();
    }
}

#[tokio::test]
async fn embedded_fetch_streams_errors_and_recovers() {
    let fixture = Fixture::new();
    let entry = fixture.write(
        "worker.mjs",
        r#"
        export default {
            fetch(req) {
                const path = new URL(req.url).pathname;
                if (path === '/throw') throw new Error('handler failed');
                if (path === '/reject') return Promise.reject(new Error('rejected handler'));
                if (path === '/invalid') return 42;
                if (path === '/empty') return new Response(null, { status: 204 });
                if (path === '/used') {
                    const response = new Response('used');
                    response.text();
                    return response;
                }
                return new Response(new ReadableStream({
                    async start(controller) {
                        await new Promise(resolve => setTimeout(resolve, 1));
                        controller.enqueue(new Uint8Array([0, 255, 65]));
                        controller.close();
                    },
                }));
            },
        };
    "#,
    );
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let req = || {
        Request::builder()
            .uri("https://example.test/")
            .body(Vec::<u8>::new())
            .unwrap()
    };
    assert!(runtime.dispatch_fetch(req()).await.is_err());
    runtime
        .load_main_module(entry.to_str().unwrap())
        .await
        .unwrap();
    for (path, message) in [
        ("/throw", "handler failed"),
        ("/reject", "rejected handler"),
        ("/invalid", ""),
        ("/used", ""),
    ] {
        let req = Request::builder()
            .uri(format!("https://example.test{path}"))
            .body(Vec::<u8>::new())
            .unwrap();
        let error = runtime.dispatch_fetch(req).await.unwrap_err();
        assert!(error.to_string().contains(message), "{error}");
    }
    let response = runtime.dispatch_fetch(req()).await.unwrap();
    assert_eq!(response.body(), &[0, 255, 65]);
    let empty = Request::builder()
        .uri("https://example.test/empty")
        .body(Vec::<u8>::new())
        .unwrap();
    let response = runtime.dispatch_fetch(empty).await.unwrap();
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert!(response.body().is_empty());
}

#[tokio::test]
async fn embedded_fetch_rejects_missing_handler() {
    let fixture = Fixture::new();
    let entry = fixture.write("worker.mjs", "export default {};");
    let mut runtime = tuki_runtime::builder().build().unwrap();
    assert!(
        runtime
            .load_main_module(entry.to_str().unwrap())
            .await
            .is_err()
    );
}
