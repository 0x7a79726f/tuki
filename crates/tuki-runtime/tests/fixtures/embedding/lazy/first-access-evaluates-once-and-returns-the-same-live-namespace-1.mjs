const api = await import('deferred:api');

assert(globalThis.deferredTargetEvaluations === undefined, 'evaluated before access');

const first = api.target();
const second = api.target();

assert(first === second, 'namespace identity');
assert(globalThis.deferredTargetEvaluations === 1, 'evaluation count');
assert(Object.prototype.toString.call(first) === '[object Module]');

assert(first.count === 0);
assert(first.increment() === 1);
assert(second.count === 1, 'live binding');
