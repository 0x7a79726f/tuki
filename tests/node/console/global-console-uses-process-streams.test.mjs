import { channel } from 'node:diagnostics_channel';
import { Writable } from 'node:stream';
import { Console } from 'node:console';
import { inspect } from 'node:util';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

function captureWrites(stream, callback) {
    const chunks = [];
    const original = stream.write;

    stream.write = (chunk) => {
        chunks.push(String(chunk));

        return true;
    };

    try {
        callback();
    } finally {
        stream.write = original;
    }

    return chunks;
}

function collectingStream() {
    const chunks = [];
    const stream = new Writable({
        decodeStrings: false,
        write(chunk, _encoding, callback) {
            chunks.push(chunk);
            callback();
        },
    });

    return { chunks, stream };
}

test('the global console writes through a replaced process.stdout.write', () => {
    const stdout = captureWrites(process.stdout, () => {
        console.log('first');
        console.count('streams');
    });
    const stderr = captureWrites(process.stderr, () => console.warn('warned'));

    equal(stdout.join(''), 'first\nstreams: 1\n');
    equal(stderr.join(''), 'warned\n');
});

test('assigning _stdout and _stderr redirects the global console', () => {
    const out = collectingStream();
    const err = collectingStream();
    const descriptor = Object.getOwnPropertyDescriptor(console, '_stdout');

    equal(typeof descriptor.get, 'function');
    equal(descriptor.enumerable, false);

    const originalStdout = console._stdout;
    const originalStderr = console._stderr;

    console._stdout = out.stream;
    console._stderr = err.stream;

    try {
        console.log('to stdout');
        console.error('to stderr');
    } finally {
        console._stdout = originalStdout;
        console._stderr = originalStderr;
    }

    equal(out.chunks.join(''), 'to stdout\n');
    equal(err.chunks.join(''), 'to stderr\n');
});

test('console methods publish their arguments before formatting', () => {
    const published = [];
    const onLog = channel('console.log');
    // Formatting reuses the published array, so record it as the subscriber sees it.
    const subscriber = (args) => published.push(args.join());

    onLog.subscribe(subscriber);

    try {
        const chunks = captureWrites(process.stdout, () => console.log('value', 1));

        equal(chunks.join(''), 'value 1\n');
    } finally {
        onLog.unsubscribe(subscriber);
    }

    equal(published.join('|'), 'value,1');
});

test('console.clear moves the cursor and clears a terminal stream', () => {
    const { chunks, stream } = collectingStream();

    stream.isTTY = true;
    new Console(stream).clear();
    equal(chunks.join(''), process.env.TERM === 'dumb' ? '' : '\u001b[1;1H\u001b[0J');

    chunks.length = 0;
    stream.isTTY = false;
    new Console(stream).clear();
    equal(chunks.join(''), '');
});

test('console.countReset emits a process warning', async () => {
    const warnings = [];
    const listener = (warning) => warnings.push(warning.message);

    process.on('warning', listener);

    try {
        new Console(collectingStream().stream).countReset('missing');
        await new Promise((resolve) => setImmediate(resolve));
    } finally {
        process.removeListener('warning', listener);
    }

    equal(warnings.join(), "Count for 'missing' does not exist");
});

test('console.table previews Map and Set iterators without consuming them', () => {
    const { chunks, stream } = collectingStream();
    const table = new Console(stream).table;
    const entries = new Map([['a', 1]]).entries();
    const values = new Set(['x']).values();

    table(entries);
    table(values);

    equal(
        chunks.join(''),
        [
            '┌───────────────────┬─────┬────────┐',
            '│ (iteration index) │ Key │ Values │',
            '├───────────────────┼─────┼────────┤',
            "│ 0                 │ 'a' │ 1      │",
            '└───────────────────┴─────┴────────┘',
            '┌───────────────────┬────────┐',
            '│ (iteration index) │ Values │',
            '├───────────────────┼────────┤',
            "│ 0                 │ 'x'    │",
            '└───────────────────┴────────┘',
            '',
        ].join('\n'),
    );
    equal(entries.next().value.join(), 'a,1');
    equal(values.next().value, 'x');
});

test('util.inspect shows the remaining entries of collection iterators', () => {
    const iterator = new Map([
        [1, 'a'],
        [2, 'b'],
    ]).entries();

    iterator.next();

    equal(inspect(iterator), "[Map Entries] { [ 2, 'b' ] }");
    equal(inspect(new Set([1, 2]).values()), '[Set Iterator] { 1, 2 }');
    equal(inspect(new Set([3]).entries()), '[Set Entries] { [ 3, 3 ] }');
    equal(iterator.next().value.join(), '2,b');
});

test('a write that overflows the stack is not swallowed', () => {
    const stream = new Writable({
        write: function write(...args) {
            return write(...args);
        },
    });
    const instance = new Console(stream, stream, true);
    let thrown;

    try {
        instance.log('Hello, world!');
    } catch (error) {
        thrown = error;
    }

    assert(thrown instanceof Error, 'expected the stack overflow to propagate');
});

test('invalid colorMode values are described with util.inspect', () => {
    const { stream } = collectingStream();

    assertThrows(() => new Console({ stdout: stream, colorMode: {} }), {
        code: 'ERR_INVALID_ARG_VALUE',
        message: "The argument 'colorMode' must be one of: 'auto', true, false. Received {}",
    });
});
