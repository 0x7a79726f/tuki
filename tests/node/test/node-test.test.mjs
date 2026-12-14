import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import nodeTimersPromises from 'node:timers/promises';
import nodeTest, { mock } from 'node:test';
import {
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertRejects,
    assertThrows,
} from '../../harness/mod.mjs';

function runFixture(name) {
    const path = fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
    const result = spawnSync(process.execPath, [path], { encoding: 'utf8' });
    const [report, failures = ''] = result.stdout.split('\n✖ failing tests:\n');
    const normalizedReport = report
        .replace(/ \([\d.]+ms\)/g, '')
        .replace(/duration_ms [\d.]+/, 'duration_ms');

    return { status: result.status, report: normalizedReport, failures, stderr: result.stderr };
}

test('node:test is only available with the node: prefix', async () => {
    await assertRejects(() => import('test'));
    equal(nodeTest.test, nodeTest);
    equal(nodeTest.it, nodeTest);
    equal(nodeTest.describe, nodeTest.suite);
    equal(nodeTest.mock, mock);
});

test('the spec reporter prints results, hooks run in order, and failures set the exit code', () => {
    const { status, report, failures, stderr } = runFixture('spec-reporter.mjs');

    equal(status, 1);
    equal(
        report,
        [
            '▶ suite',
            '  ✔ passes',
            '  ✖ fails',
            '  ﹣ skipped # SKIP',
            '  ✔ unfinished # TODO',
            '  ▶ nested',
            '    ✔ inner',
            '  ✔ nested',
            '✖ suite',
            '▶ parent',
            '  ✔ child',
            '  ✔ callback child',
            '✔ parent',
            'ℹ a note',
            '✖ throws',
            '✖ uncaught error fails the running test',
            '✖ times out',
            'ℹ tests 11',
            'ℹ suites 2',
            'ℹ pass 5',
            'ℹ fail 3',
            'ℹ cancelled 1',
            'ℹ skipped 1',
            'ℹ todo 1',
            'ℹ duration_ms',
            '',
        ].join('\n'),
    );
    assert(failures.includes('Error: boom'), failures);
    assert(failures.includes('Error: late'), failures);
    assert(failures.includes('test timed out after 10ms'), failures);
    assert(/test at \S*spec-reporter\.mjs:\d+:\d+/.test(failures), failures);
    assertEquals(JSON.parse(stderr), [
        'root before',
        'describe body',
        'module end',
        'suite before',
        'root beforeEach passes',
        'root beforeEach fails',
        'root beforeEach unfinished',
        'root beforeEach inner',
        'suite after',
        'root beforeEach parent',
        'root beforeEach child',
        'root beforeEach callback child',
        'root beforeEach throws',
        'root beforeEach uncaught error fails the running test',
        'root beforeEach times out',
    ]);
});

test('test contexts support plans, waitFor, hooks, and scoped mocks', () => {
    const { status, report } = runFixture('context.mjs');

    equal(status, 0, report);
    assert(report.includes('ℹ pass 12\nℹ fail 0\n'), report);
});

test('mock.fn records calls and supports one-off implementations', () => {
    const add = mock.fn((a, b) => a + b);

    add.mock.mockImplementationOnce(() => 'once');
    equal(add(1, 2), 'once');
    equal(add(1, 2), 3);
    equal(add.mock.callCount(), 2);
    assertEquals(add.mock.calls[1].arguments, [1, 2]);
    equal(add.mock.calls[1].result, 3);

    const limited = mock.fn(
        () => 'original',
        () => 'mocked',
        { times: 1 },
    );

    equal(limited(), 'mocked');
    equal(limited(), 'original');

    assertThrows(
        () =>
            mock.fn(
                () => {},
                () => {},
                { times: 0 },
            ),
        { code: 'ERR_OUT_OF_RANGE' },
    );
    mock.reset();
});

test('mock.method, getters, and properties restore the original definitions', () => {
    const object = {
        greet(name) {
            return `hello ${name}`;
        },
        get size() {
            return 1;
        },
        count: 1,
    };

    const greet = mock.method(object, 'greet', (name) => `hi ${name}`);
    const size = mock.getter(object, 'size', () => 2);
    const proxy = mock.property(object, 'count', 5);

    equal(object.greet('a'), 'hi a');
    equal(greet.mock.calls[0].this, object);
    equal(object.size, 2);
    equal(size.mock.callCount(), 1);
    equal(object.count, 5);
    equal(proxy.mock.accessCount(), 1);

    assertThrows(() => mock.method(object, 'count'), { code: 'ERR_INVALID_ARG_VALUE' });
    assertThrows(() => mock.method(object, 1), { code: 'ERR_INVALID_ARG_TYPE' });

    mock.restoreAll();

    equal(object.greet('a'), 'hello a');
    equal(object.size, 1);
    equal(object.count, 1);
    mock.reset();
});

test('mock timers control setTimeout, setInterval, and Date', () => {
    const calls = [];

    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 });

    try {
        setTimeout(() => calls.push('timeout'), 50);

        const interval = setInterval(() => calls.push('interval'), 20);

        equal(Date.now(), 1000);
        equal(new Date().getTime(), 1000);

        mock.timers.tick(45);
        assertEquals(calls, ['interval', 'interval']);

        mock.timers.tick(5);
        assertEquals(calls, ['interval', 'interval', 'timeout']);
        clearInterval(interval);

        mock.timers.runAll();
        equal(calls.length, 3);
        equal(Date.now(), 1050);

        assertThrows(() => mock.timers.enable(), { code: 'ERR_INVALID_STATE' });
    } finally {
        mock.timers.reset();
    }

    assertThrows(() => mock.timers.tick(), { code: 'ERR_INVALID_STATE' });
    assertThrows(() => mock.timers.enable({ apis: ['nope'] }), { code: 'ERR_INVALID_ARG_VALUE' });
    assert(Date.now() > 1_000_000, 'Date is restored');
});

test('mocked promise intervals deliver ticks queued before an abort', async () => {
    mock.timers.enable({ apis: ['setInterval'] });

    try {
        const controller = new AbortController();
        const iterator = nodeTimersPromises.setInterval(10, 'value', {
            signal: controller.signal,
        });
        const first = iterator.next();
        const second = iterator.next();

        mock.timers.tick(10);
        controller.abort();
        mock.timers.tick(10);

        assertEquals(await first, { value: 'value', done: false });
        await assertRejects(() => second, { name: 'AbortError' });
    } finally {
        mock.timers.reset();
    }
});
