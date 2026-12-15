// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('process timing and memory values are well formed', async () => {
    const start = process.hrtime();
    const startBigint = process.hrtime.bigint();

    equal(start.length, 2);
    assert(Number.isInteger(start[0]) && Number.isInteger(start[1]), 'integer hrtime');
    assert(start[1] < 1e9, 'nanoseconds below one second');
    equal(typeof startBigint, 'bigint');

    const difference = process.hrtime(start);

    assert(difference[0] >= 0 && difference[1] >= 0, 'monotonic difference');
    assert(process.hrtime.bigint() >= startBigint, 'monotonic bigint');
    assert(process.uptime() >= 0, 'uptime');

    const usage = process.memoryUsage();

    equal(Object.keys(usage).join(','), 'rss,heapTotal,heapUsed,external,arrayBuffers');
    assert(usage.rss > 0, 'host resident set size');
    assert(process.memoryUsage.rss() > 0, 'rss shortcut');
    equal(typeof process.cwd(), 'string');
    equal(typeof process.pid, 'number');
    equal(typeof process.ppid, 'number');

    const failures = [];

    for (const value of [1, [1], [1, 2, 3]]) {
        try {
            process.hrtime(value);
        } catch (error) {
            failures.push(error.code);
        }
    }

    equal(failures.join(','), 'ERR_INVALID_ARG_TYPE,ERR_OUT_OF_RANGE,ERR_OUT_OF_RANGE');
});

test('process heap statistics are available', () => {
    const usage = process.memoryUsage();

    assert(usage.heapUsed > 0 && usage.heapUsed <= usage.heapTotal, 'engine usage');
});

test('memory usage accounts for ArrayBuffer backing storage separately', () => {
    const before = process.memoryUsage();
    const buffer = new ArrayBuffer(8 * 1024 * 1024);
    const view = new Uint8Array(buffer);
    view[0] = 42;
    const after = process.memoryUsage();

    assert(after.heapUsed > 0 && after.heapUsed <= after.heapTotal);
    assert(after.arrayBuffers >= buffer.byteLength, 'owned buffer backing storage');
    assert(after.arrayBuffers - before.arrayBuffers >= 4 * 1024 * 1024, 'allocation is visible');
    assert(after.external >= after.arrayBuffers, 'buffers are a subset of external memory');
    equal(view[0], 42);
});
