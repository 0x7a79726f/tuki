const api = await import('deferred:api');

assert(api.probePrivate().secret === 42, 'granted module');

const denied = api.request('tuki:outsider/secret');

assert(denied.code === 'ERR_ACCESS_DENIED', String(denied.code));
assert(denied.message.includes('tuki:outsider/secret'), denied.message);
assert(denied.message.includes('tuki:deferred/loader'), denied.message);

const unknown = api.request('tuki:deferred/missing');

assert(unknown.code === 'ERR_UNKNOWN_BUILTIN_MODULE', String(unknown.code));

const relative = api.request('./target.ts');

assert(relative.code === 'ERR_UNKNOWN_BUILTIN_MODULE', String(relative.code));

const invalid = api.request(42);

assert(invalid instanceof TypeError, String(invalid));

// Aliases resolve to their canonical identity.
assert(api.loadAndCall('probe-private') === api.probePrivate(), 'alias identity');
