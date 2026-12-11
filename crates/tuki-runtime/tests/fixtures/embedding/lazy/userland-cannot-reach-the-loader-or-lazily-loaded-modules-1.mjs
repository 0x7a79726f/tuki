const api = await import('deferred:api');

api.target();

async function importCode(specifier) {
    try {
        await import(specifier);
    } catch (error) {
        return error.code;
    }

    return 'loaded';
}

const cases = [
    ['tuki:core/lazy', 'ERR_UNKNOWN_BUILTIN_MODULE'],
    ['tuki:core/lazy|tuki:deferred/loader', 'ERR_UNKNOWN_BUILTIN_MODULE'],
    ['tuki:core/lazy|file:///spoof.js', 'ERR_UNKNOWN_BUILTIN_MODULE'],
    ['tuki:deferred/loader', 'ERR_ACCESS_DENIED'],
    // The target is cached in QuickJS, and access control still applies.
    ['tuki:deferred/target', 'ERR_ACCESS_DENIED'],
    // Public built-ins cannot import the loader.
    ['deferred:exposed', 'ERR_UNKNOWN_BUILTIN_MODULE'],
];

for (const [specifier, expected] of cases) {
    const code = await importCode(specifier);

    assert(code === expected, `${specifier}: ${code}`);
}

assert(!('load' in api), 'public module exposes no loader');
