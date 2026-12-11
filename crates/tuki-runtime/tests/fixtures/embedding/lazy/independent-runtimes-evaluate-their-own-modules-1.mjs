const api = await import('deferred:api');

api.target().increment();
api.target().increment();

assert(globalThis.deferredTargetEvaluations === 1, 'evaluation count');
assert(api.target().count === 2, 'per-runtime state');
