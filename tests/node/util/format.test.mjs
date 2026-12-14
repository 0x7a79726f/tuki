import util, { format, formatWithOptions } from 'node:util';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('util.format replaces placeholders and appends remaining arguments', () => {
    equal(util.format, format);
    equal(format('%s=%d', 'a', 1, { x: 1 }), 'a=1 { x: 1 }');
    equal(format('%i %f %j', '42.9px', '1.5e1', [1]), '42 15 [1]');
    equal(format('%s %s', 1n, -0), '1n -0');
    equal(format('%d', Symbol('s')), 'NaN');
    equal(format('%c%s', 'color: red', 'text'), 'text');
    equal(format('100%% %s', 'done'), '100% done');
    equal(format('%s'), '%s');
    equal(format('%x', 1), '%x 1');
    equal(format(1, 2, 'three'), '1 2 three');
    equal(format(), '');
});

test('util.format calls user-defined toString methods and inspects other objects', () => {
    class Point {
        toString() {
            return 'point';
        }
    }

    equal(format('%s', new Point()), 'point');
    equal(format('%s', { toString: () => 'custom' }), 'custom');
    equal(format('%s', { a: { b: 1 } }), '{ a: [Object] }');
    equal(format('%s', new Error('message').message), 'message');
    equal(format('%s', [1, [2, [3]]]), '[ 1, [Array] ]');
});

test('util.format reports circular JSON', () => {
    const value = {};

    value.self = value;
    equal(format('%j', value), '[Circular]');
});

test('util.formatWithOptions validates its options', () => {
    equal(formatWithOptions({ colors: false }, '%s', 'x', { a: 1 }), 'x { a: 1 }');
    assertThrows(() => formatWithOptions(null, 'x'), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
});

test('util.inspect starts errors with their heading and ends at the last frame', () => {
    function createError() {
        return new TypeError('broken');
    }

    const output = util.inspect(createError());

    equal(output.startsWith('TypeError: broken\n    at createError'), true);
    equal(output.endsWith('\n'), false);
});

test('format object specifiers distinguish hidden properties and inspection depth', () => {
    const object = { visible: 1 };

    Object.defineProperty(object, 'hidden', { value: 2 });

    equal(format('%o', object), '{ visible: 1, [hidden]: 2 }');
    equal(format('%O', object), '{ visible: 1 }');
    equal(format('%o', [1]), '[ 1, [length]: 1 ]');
    equal(formatWithOptions({ depth: 0 }, '%O', { nested: { value: 1 } }), '{ nested: [Object] }');
});

test('inspect formats constructors, null prototypes, sparse arrays and circular references', () => {
    class Point {
        x = 1;
    }

    const object = {};

    object.self = object;

    equal(util.inspect(new Point()), 'Point { x: 1 }');
    equal(
        util.inspect(Object.assign(Object.create(null), { x: 1 })),
        '[Object: null prototype] { x: 1 }',
    );
    equal(util.inspect([, , 3]), '[ <2 empty items>, 3 ]');
    equal(util.inspect(object), '<ref *1> { self: [Circular *1] }');
    equal(
        util.inspect(async function task() {}),
        '[AsyncFunction: task]',
    );
    equal(
        util.inspect(function* values() {}),
        '[GeneratorFunction: values]',
    );
});

test('inspect reads promise and proxy internals without running user traps', () => {
    let traps = 0;
    const proxy = new Proxy(
        { value: 1 },
        {
            get() {
                traps++;
                throw new Error('get trap');
            },
            ownKeys() {
                traps++;
                throw new Error('ownKeys trap');
            },
        },
    );
    const revoked = Proxy.revocable({}, {});

    revoked.revoke();

    equal(util.inspect(new Promise(() => {})), 'Promise { <pending> }');
    equal(util.inspect(Promise.resolve(5)), 'Promise { 5 }');
    equal(util.inspect(proxy), '{ value: 1 }');
    equal(util.inspect(revoked.proxy), '<Revoked Proxy>');
    equal(traps, 0);
});

test('inspect leaves getters untouched by default and honors explicit options', () => {
    let reads = 0;
    const object = {
        get value() {
            reads++;
            return 3;
        },
    };

    equal(util.inspect(object), '{ value: [Getter] }');
    equal(reads, 0);
    equal(util.inspect(object, { getters: true }), '{ value: [Getter: 3] }');
    equal(reads, 1);
    equal(util.inspect({ b: 2, a: 1 }, { sorted: true }), '{ a: 1, b: 2 }');
    equal(util.inspect(1234567, { numericSeparator: true }), '1_234_567');
    equal(util.inspect(new Map([['a', 1]])), "Map(1) { 'a' => 1 }");
    equal(util.inspect(new Set([1, 2])), 'Set(2) { 1, 2 }');
    equal(
        util.inspect(Object.setPrototypeOf(new Map([['a', 1]]), null)),
        "[Map(1): null prototype] { 'a' => 1 }",
    );
    equal(
        util.inspect(Object.setPrototypeOf(new Set([1]), null)),
        '[Set(1): null prototype] { 1 }',
    );
});
