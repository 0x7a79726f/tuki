const api = await import('deferred:api');

const first = api.asyncParent();
const second = api.asyncParent();

assert(first.code === 'ERR_LAZY_MODULE_ASYNC', String(first.code));
assert(first.message.includes('tuki:deferred/async-child'), first.message);
assert(second.code === 'ERR_LAZY_MODULE_ASYNC', String(second.code));

assert(globalThis.deferredAsyncChild === undefined, 'child side effect');
assert(globalThis.deferredAsyncParent === undefined, 'parent side effect');
