for (const name of ['console', 'setTimeout', 'TextEncoder', 'Buffer']) {
    assert(!(name in globalThis), name);
}

await new Promise((resolve) => queueMicrotask(resolve));

for (const name of ['node:fs', 'fs', 'node:buffer', 'tuki:fs/ops', 'tuki:core/ops']) {
    let denied = false;

    try {
        await import(name);
    } catch {
        denied = true;
    }

    assert(denied, name);
}
