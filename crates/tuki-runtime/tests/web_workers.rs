#![cfg(feature = "workers")]

#[tokio::test]
async fn web_workers_and_ports() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/web-workers/echo.mjs");
    let path = path
        .to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    let source = format!(
        r#"
        const check = (condition) => {{ if (!condition) throw new Error('worker assertion'); }};
        check(typeof Worker === 'function');
        const {{ port1, port2 }} = new MessageChannel();
        check(port1 instanceof EventTarget);
        check(port2 instanceof MessagePort);
        const pending = new Promise(resolve => {{
            port2.addEventListener('message', resolve, {{ once: true }});
            port2.start();
        }});
        port1.postMessage({{ n: 42n }});
        const event = await pending;
        check(event instanceof MessageEvent && event.data.n === 42n && event.isTrusted);
        check(event.target === port2);
        port1.close(); port2.close();
        const a = new BroadcastChannel('web-worker-test');
        const b = new BroadcastChannel('web-worker-test');
        const broadcast = new Promise(resolve => b.onmessage = resolve);
        a.postMessage('broadcast');
        check((await broadcast).data === 'broadcast');
        a.close(); b.close();
        const worker = new Worker("{path}", {{ type: 'module' }});
        check(worker instanceof EventTarget);
        const result = new Promise((resolve, reject) => {{
            worker.onmessage = resolve;
            worker.onerror = event => reject(new Error(event.message));
        }});
        worker.postMessage(21);
        check((await result).data === 42);
        check(worker.terminate() === undefined);
    "#
    );
    runtime.execute_main(&source, None).await.unwrap();
}
