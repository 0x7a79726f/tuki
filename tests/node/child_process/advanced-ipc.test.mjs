import { fork } from 'node:child_process';
import { once } from 'node:events';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('advanced IPC preserves cyclic graphs, BigInt, maps, sets and typed arrays', async () => {
    const child = fork(new URL('./fixtures/advanced-ipc.mjs', import.meta.url), [], {
        serialization: 'advanced',
        silent: true,
    });
    // Node 24 does not emit 'close' after the parent calls disconnect(), so wait for 'exit'.
    const exited = once(child, 'exit');
    try {
        const value = {
            big: 12345678901234567890n,
            date: new Date(123456789),
            pattern: /hello/gi,
            map: new Map(),
            set: new Set(),
            bytes: new Uint16Array([42, 65535]),
            nil: undefined,
            number: NaN,
            error: new TypeError('marker'),
        };
        value.self = value;
        value.map.set(value, value.bytes);
        value.set.add(value);
        assertThrows(() => child.send({ fn() {} }));
        const response = once(child, 'message');
        child.send(value);
        const [copy] = await response;
        equal(copy.big, value.big);
        equal(copy.self, copy);
        equal(copy.date.getTime(), value.date.getTime());
        equal(copy.pattern.source, 'hello');
        equal(copy.pattern.flags, 'gi');
        equal(copy.map.get(copy), copy.bytes);
        assert(copy.set.has(copy));
        assert(copy.bytes instanceof Uint16Array);
        equal(copy.bytes[1], 65535);
        equal(copy.nil, undefined);
        assert(Number.isNaN(copy.number));
        assert(copy.error instanceof TypeError);
        equal(copy.error.message, 'marker');
        child.disconnect();
        equal((await exited)[0], 0);
    } finally {
        if (child.connected) child.disconnect();
        if (child.exitCode === null && child.signalCode === null) child.kill();
    }
});
