const api = await import('deferred:api');

const first = api.failing();
const second = api.failing();

assert(first instanceof Error, String(first));
assert(first.message === 'deferred failure', first.message);
assert(first === second, 'same error');
assert(globalThis.deferredFailingEvaluations === 1, 'evaluation count');
assert(first.stack.includes('tests/extension-fixture/js/deferred/failing.ts:5:'), first.stack);
