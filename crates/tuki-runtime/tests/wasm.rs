#![cfg(feature = "wasm")]

use tuki_runtime::builder;

#[tokio::test]
async fn wasm_handles_and_buffers_survive_collection() {
    let mut runtime = builder().build().unwrap();
    runtime
        .preload(
            r#"
        // Module that imports env.memory and exports load(i32)->i32.
        const bytes = new Uint8Array([
            0,97,115,109,1,0,0,0,1,6,1,96,1,127,1,127,
            2,15,1,3,101,110,118,6,109,101,109,111,114,121,2,0,1,
            3,2,1,0,7,8,1,4,108,111,97,100,0,0,
            10,9,1,7,0,32,0,45,0,0,11,
        ]);
        {
            const memory = new WebAssembly.Memory({initial:1,maximum:2});
            const module = new WebAssembly.Module(bytes);
            const instance = new WebAssembly.Instance(module,{env:{memory}});
            globalThis.retainedBuffer = memory.buffer;
            globalThis.retainedLoad = instance.exports.load;
        }
    "#,
            "wasm-preload.mjs",
        )
        .await
        .unwrap();
    runtime.run_gc();
    runtime.run_gc();
    runtime
        .execute_main(
            r#"
        const view = new Uint8Array(globalThis.retainedBuffer);
        view[123] = 74;
        if (globalThis.retainedLoad(123) !== 74) throw Error('WASM memory lost across GC');
        delete globalThis.retainedLoad;
        delete globalThis.retainedBuffer;
    "#,
            None,
        )
        .await
        .unwrap();
    runtime.run_gc();
    runtime.run_gc();
}
