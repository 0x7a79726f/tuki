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
