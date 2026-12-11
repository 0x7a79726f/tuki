const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
const { fail } = require('./lib.cjs');

// A frame whose caller falls past the limit cannot be classified.
Error.stackTraceLimit = 50;

function caller() {
    fail();
}

function stackOf(operation) {
    try {
        operation();
    } catch (error) {
        return error.stack;
    }
}

const nested = stackOf(caller);
const atLoad = stackOf(() => require('./load.cjs'));
const missing = stackOf(() => require('./missing.cjs'));

for (const stack of [nested, atLoad, missing]) {
    assert(!stack.includes('commonjs'), stack);
    assert(!stack.includes('(native)'), stack);
}

const lines = nested.trim().split('\n');

equal(lines.length, 4);
assert(lines[0].includes('at fail (') && lines[0].includes('lib.cjs:2:'), nested);
assert(lines[1].includes('at caller (') && lines[1].includes('main.cjs:'), nested);
assert(lines[2].includes('at stackOf ('), nested);
assert(lines[3].includes('main.cjs:'), nested);
assert(atLoad.includes('load.cjs:1:'), atLoad);

// Other native frames stay visible.
const native = stackOf(() => [1].map(() => fail()));

assert(native.includes('at map (native)'), native);

Error.prepareStackTrace = (_, sites) => {
    return sites.map((site) => site.getFileName()).join('\n');
};

const raw = stackOf(() => require('./load.cjs'));

Error.prepareStackTrace = undefined;

assert(raw.includes('tuki:core/commonjs'), raw);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
