import nodeConsole, { Console, log } from 'node:console';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

// Node's Console manages error listeners on the streams it writes to.
function createStream() {
    const chunks = [];

    return {
        chunks,
        write(chunk) {
            chunks.push(chunk);

            return true;
        },
        once() {},
        removeListener() {},
        listenerCount() {
            return 0;
        },
    };
}

const methodNames = [
    'log',
    'info',
    'debug',
    'warn',
    'error',
    'dir',
    'time',
    'timeEnd',
    'timeLog',
    'trace',
    'assert',
    'clear',
    'count',
    'countReset',
    'group',
    'groupEnd',
    'table',
    'dirxml',
    'groupCollapsed',
];

test('the global console is configurable and shared with node:console', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'console');

    equal(descriptor.writable, true);
    equal(descriptor.enumerable, false);
    equal(descriptor.configurable, true);
    equal(nodeConsole, console);
    equal(log, console.log);
    equal(console instanceof Console, true);
    equal(console.Console, Console);
    equal(Object.prototype.toString.call(console), '[object console]');
});

test('console methods are bound own properties', () => {
    for (const name of methodNames) {
        const descriptor = Object.getOwnPropertyDescriptor(console, name);

        equal(typeof descriptor.value, 'function', name);
        equal(descriptor.enumerable, true, name);
        equal(descriptor.value.name, name);
        equal('prototype' in descriptor.value, false, name);
    }

    const stream = createStream();
    const instance = new Console(stream);
    const { log: detached } = instance;

    detached('detached');
    equal(stream.chunks[0], 'detached\n');
    equal(Object.keys(instance).join(), methodNames.join());
    equal(
        Object.getOwnPropertyNames(Console.prototype).join(),
        ['constructor', ...methodNames].join(),
    );
});

test('the Console constructor validates streams and options', () => {
    const stream = createStream();

    assertThrows(() => new Console(), {
        name: 'TypeError',
        code: 'ERR_CONSOLE_WRITABLE_STREAM',
        message: 'Console expects a writable stream instance for stdout',
    });
    assertThrows(() => new Console({}), { code: 'ERR_CONSOLE_WRITABLE_STREAM' });
    assertThrows(() => new Console(stream, {}), {
        code: 'ERR_CONSOLE_WRITABLE_STREAM',
        message: 'Console expects a writable stream instance for stderr',
    });
    assertThrows(() => new Console({ stdout: stream, colorMode: 3 }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_VALUE',
        message: "The argument 'colorMode' must be one of: 'auto', true, false. Received 3",
    });
    assertThrows(() => new Console({ stdout: stream, groupIndentation: 2000 }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
    });
    assertThrows(() => new Console({ stdout: stream, inspectOptions: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });

    equal(Console(stream) instanceof Console, true);
});

test('console formats printf-style placeholders like util.format()', () => {
    const stream = createStream();
    const instance = new Console(stream);

    instance.log(
        '%s|%d|%i|%f|%j|%O|%c|%%|%x',
        'a',
        1.5,
        2.7,
        '3.5',
        { a: 1 },
        { c: 2 },
        'css',
        'x',
    );
    instance.log('%s', -0, '%d', 12n);
    instance.log('%s', 12n, Symbol('q'), { toString: () => 'x' });
    instance.log('%d %i %f', '0x10', 'abc', 12n);
    instance.log('%', '%s');
    instance.log(5, '%s', 'x');
    instance.log('%s', [1, [2, [3]]], new Date(0));

    const cycle = {};

    cycle.self = cycle;
    instance.log('%j', cycle);
    instance.log();

    equal(
        stream.chunks.join(''),
        [
            'a|1.5|2|3.5|{"a":1}|{ c: 2 }||%|%x x',
            '-0 %d 12n',
            '12n Symbol(q) { toString: [Function: toString] }',
            '16 NaN 12',
            '% %s',
            '5 %s x',
            '[ 1, [Array] ] 1970-01-01T00:00:00.000Z',
            '[Circular]',
            '',
            '',
        ].join('\n'),
    );
});

test('console formats hidden properties with %o and normal objects with %O', () => {
    const stream = createStream();
    const instance = new Console(stream);
    const object = { visible: 1 };

    Object.defineProperty(object, 'hidden', { value: 2 });
    instance.log('%d %o %O', 42, object, object);
    instance.warn('%o', [1]);

    equal(
        stream.chunks.join(''),
        '42 { visible: 1, [hidden]: 2 } { visible: 1 }\n[ 1, [length]: 1 ]\n',
    );
});

test('console groups, counters and assertions follow Node', () => {
    const stdout = createStream();
    const stderr = createStream();
    const instance = new Console({ stdout, stderr, groupIndentation: 3 });

    instance.group('outer');
    instance.log('multi\nline');
    instance.groupCollapsed();
    instance.warn('deep');
    instance.groupEnd();
    instance.groupEnd();
    instance.groupEnd();
    instance.log('after');
    instance.count();
    instance.count();
    instance.count('x');
    instance.countReset();
    instance.count();
    instance.assert(false, 'message %s', 'value');
    instance.assert(false);
    instance.assert(false, { a: 1 });
    instance.assert(true, 'hidden');

    equal(
        stdout.chunks.join(''),
        'outer\n   multi\n   line\nafter\ndefault: 1\ndefault: 2\nx: 1\ndefault: 1\n',
    );
    equal(
        stderr.chunks.join(''),
        '      deep\nAssertion failed: message value\nAssertion failed\n' +
            'Assertion failed { a: 1 }\n',
    );
});

test('console.trace writes a heading and the caller frame to stderr', () => {
    const stream = createStream();
    const instance = new Console(stream);

    function traceCaller() {
        instance.trace('value %d', 1);
    }

    traceCaller();

    const lines = stream.chunks[0].split('\n');

    equal(lines[0], 'Trace: value 1');
    assert(lines[1].startsWith('    at traceCaller '), lines[1]);
});

test('console.timeLog and timeEnd report elapsed time', () => {
    const stream = createStream();
    const instance = new Console(stream);

    instance.time('label');
    instance.timeLog('label', 'extra', { a: 1 });
    instance.timeEnd('label');

    assert(/^label: \d+(\.\d+)?ms extra \{ a: 1 \}\n$/.test(stream.chunks[0]), stream.chunks[0]);
    assert(/^label: \d+(\.\d+)?ms\n$/.test(stream.chunks[1]), stream.chunks[1]);
    equal(stream.chunks.length, 2);
});

test('console ignores stream errors unless asked not to', () => {
    const failing = {
        ...createStream(),
        write() {
            throw new Error('boom');
        },
    };

    new Console(failing).log('ignored');

    assertThrows(() => new Console({ stdout: failing, ignoreErrors: false }).log('x'), {
        message: 'boom',
    });
});

test('subclasses can override bound console methods', () => {
    const stream = createStream();
    let received;

    class Subclass extends Console {
        log(value) {
            received = value;
        }
    }

    const instance = new Subclass(stream);
    const { log: detached } = instance;

    detached('value');
    equal(received, 'value');
    equal(instance instanceof Subclass, true);
    equal(stream.chunks.length, 0);
});
