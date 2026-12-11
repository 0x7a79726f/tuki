const api = await import('deferred:api');

const reentrant = api.reentrant();

assert(!(reentrant instanceof Error), 'reentrant module failed');
assert(reentrant.error.code === 'ERR_LAZY_MODULE_CYCLE', String(reentrant.error));
assert(api.reentrant() === reentrant, 'settled namespace');

const cycle = api.cycle();

assert(cycle.nested.code === 'ERR_LAZY_MODULE_CYCLE', String(cycle.nested));
assert(cycle.nested.message.includes('tuki:deferred/cycle-a'), cycle.nested.message);
assert(api.cycle() === cycle, 'settled namespace');

// Once cycle-a has finished evaluating, cycle-c can link and evaluate.
const late = api.loadAndCall('tuki:deferred/cycle-c');

assert(late.value === cycle.nested, 'cycle-c value');
