import os, { cpus, availableParallelism } from 'node:os';
import bare from 'os';
import { Buffer } from 'node:buffer';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('OS identity, memory and parallelism', () => {
    equal(os, bare);
    equal(os.cpus, cpus);
    equal(os.availableParallelism, availableParallelism);
    equal(os.arch(), process.arch);
    equal(os.platform(), process.platform);
    equal(os.EOL, process.platform === 'win32' ? '\r\n' : '\n');
    equal(os.devNull, process.platform === 'win32' ? '\\\\.\\nul' : '/dev/null');
    assert(['LE', 'BE'].includes(os.endianness()));
    assert(Number.isInteger(availableParallelism()) && availableParallelism() >= 1);
    assert(os.totalmem() > 0);
    assert(os.freemem() >= 0 && os.freemem() <= os.totalmem());
    assert(os.uptime() >= 0);
    for (const fn of [os.hostname, os.type, os.machine, os.release, os.version]) {
        assert(typeof fn() === 'string' && fn().length > 0);
    }
    equal(os.loadavg().length, 3);
    assert(os.loadavg().every((value) => Number.isFinite(value) && value >= 0));
});

test('CPU snapshots and interfaces are fresh', () => {
    const first = cpus();
    const second = cpus();
    assert(Array.isArray(first) && Array.isArray(second));
    assert(first !== second);
    for (const cpu of second) {
        assert(typeof cpu.model === 'string');
        assert(Number.isFinite(cpu.speed) && cpu.speed >= 0);
        for (const name of ['user', 'nice', 'sys', 'idle', 'irq']) {
            assert(Number.isFinite(cpu.times[name]) && cpu.times[name] >= 0);
        }
    }
    if (first.length && second.length) {
        assert(first[0] !== second[0] && first[0].times !== second[0].times);
    }
    const interfaces = os.networkInterfaces();
    assert(interfaces !== os.networkInterfaces());
    for (const entries of Object.values(interfaces)) {
        for (const entry of entries) {
            assert(typeof entry.address === 'string' && typeof entry.netmask === 'string');
            assert(['IPv4', 'IPv6'].includes(entry.family));
            assert(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(entry.mac));
            assert(typeof entry.internal === 'boolean');
            if (entry.family === 'IPv6') assert(Number.isInteger(entry.scopeid));
        }
    }
});

test('account info, temporary directory, priority and constants', () => {
    const user = os.userInfo();
    assert(typeof user.username === 'string' && typeof user.homedir === 'string');
    const bytes = os.userInfo({ encoding: 'buffer' });
    assert(Buffer.isBuffer(bytes.username));
    assert(Buffer.isBuffer(bytes.homedir));
    equal(bytes.username.toString(), user.username);
    assert(os.homedir().length > 0);
    const key = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
    const previous = process.env[key];
    try {
        process.env[key] = process.platform === 'win32' ? 'C:\\temporary\\' : '/temporary/';
        equal(os.tmpdir(), process.platform === 'win32' ? 'C:\\temporary' : '/temporary');
    } finally {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
    }
    assert(Number.isInteger(os.getPriority()));
    equal(os.constants.priority.PRIORITY_NORMAL, 0);
    equal(os.constants.priority.PRIORITY_LOW, 19);
    assert(Object.isFrozen(os.constants.signals));
    assertThrows(() => os.getPriority('bad'), { code: 'ERR_INVALID_ARG_TYPE' });
    assertThrows(() => os.setPriority(20), { code: 'ERR_OUT_OF_RANGE' });
});

test('lazy CPU arrays retain ordinary array operations and independent snapshots', () => {
    const first = cpus();
    const second = cpus();
    assert(Array.isArray(first));
    equal(first.length, Object.keys(first).length);
    if (first.length === 0 || second.length === 0) return;

    const value = first[0];
    if (value === undefined) return;
    equal(first[0], value);
    assert(first[0] !== second[0]);
    const replacement = { model: 'replacement', speed: 0, times: value.times };
    const modified = cpus();
    modified[0] = replacement;
    if (modified.length > 1) {
        delete modified[1];
        if (modified.length > 2) void modified[2];
        assert(!(1 in modified));
    }
    equal(modified[0], replacement);
    equal(first[0], value);
    equal(modified.slice(0, 1)[0], replacement);
});
