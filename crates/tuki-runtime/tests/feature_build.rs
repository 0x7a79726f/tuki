//! Verify that every feature selection can initialize its dependency graph.

#[tokio::test]
async fn selected_extensions_initialize_and_keep_builtin_identity() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let source = [
        "void 0;",
        #[cfg(feature = "node")]
        r#"
        const node = await import('node:process');
        if (node.default !== process) throw new Error('process identity');
        const buffer = await import('node:buffer');
        if (buffer.Blob !== globalThis.Blob || buffer.File !== globalThis.File)
            throw new Error('buffer Blob/File identity');
        if (buffer.default.Blob !== buffer.Blob || buffer.default.File !== buffer.File)
            throw new Error('buffer default Blob/File identity');
        "#,
        #[cfg(all(feature = "node", feature = "blob"))]
        r#"
        const stream = await import('node:stream');
        const bare = await import('stream');
        if (stream !== bare) throw new Error('stream identity');

        const promises = await import('node:stream/promises');
        if (stream.promises !== promises.default) throw new Error('stream promises identity');
        if (process.stdout !== node.stdout) throw new Error('stdio identity');
        "#,
        #[cfg(feature = "fs")]
        r#"
        const fs = await import('node:fs');
        const promisesFs = await import('node:fs/promises');
        if (fs.promises !== promisesFs.default) throw new Error('fs promises identity');
        "#,
        #[cfg(feature = "fetch")]
        "if (await new Response('ok').text() !== 'ok') throw new Error('Fetch body');",
        #[cfg(feature = "performance")]
        r#"
        const mark = performance.mark('feature', { startTime: 1 });
        const measure = performance.measure('feature', { start: 'feature', end: 3 });
        if (mark.startTime !== 1 || measure.duration !== 2) throw new Error('User Timing');
        "#,
        #[cfg(feature = "http")]
        r#"
        const { serve } = await import('tuki:http');
        const server = serve({
            hostname: '127.0.0.1',
            port: 0,
            fetch: () => new Response('ok'),
        });

        await server.stop(true);
        "#,
    ]
    .join("\n");

    runtime.execute_main(&source, None).await.unwrap();
}
