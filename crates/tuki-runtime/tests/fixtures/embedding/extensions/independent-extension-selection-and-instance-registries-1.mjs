assert(typeof setImmediate === 'function');
assert(!('TextEncoder' in globalThis));
assert(!('console' in globalThis));

const { setImmediate: immediate } = await import('timers/promises');

assert((await immediate(42)) === 42);
