# Embedded Fetch dispatch

A Rust host can run a worker-style ES module without starting an HTTP server.

```ts
// worker.mts
let requests = 0;
export default {
    async fetch(req: Request) {
        return new Response(`Request ${++requests}: ${new URL(req.url).pathname}`);
    },
};
```

```rust
use tuki_runtime::{builder, http::Request};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut runtime = builder().build()?;
    runtime.load_main_module("worker.mts").await?;

    let req = Request::builder()
        .uri("https://example.test/hello")
        .body(Vec::<u8>::new())?;
    let res = runtime.dispatch_fetch(req).await?;
    println!("{}: {}", res.status(), String::from_utf8_lossy(res.body()));
    Ok(())
}
```

Use an active Tokio runtime and the Fetch extension (included in the standard builder).
The HTTP server extension is not required. The module runs once, including top-level
await, and the default export's handler is retained with its receiver. Calls reuse
module state and run sequentially on the owning VM thread. Handler rejections and
invalid responses become Rust errors rather than automatic 500 responses. The host
owns routing, HTTP framing (including HEAD), limits, timeouts, and any networking.

`dispatch_fetch()` accepts a buffered request with an absolute HTTP(S) URI and returns a
buffered response. A stream returned by JavaScript is consumed before Rust receives
the response; incremental response streaming, per-request cancellation, and worker
pooling are not included. Unrelated pending tasks are retained, but JavaScript only
advances when the runtime is driven. If an in-flight dispatch is cancelled, discard
the runtime. This API does not sandbox untrusted code; choose extensions and isolation
appropriate for the host.
