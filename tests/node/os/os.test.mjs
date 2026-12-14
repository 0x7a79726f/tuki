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

test('CPU arrays are ordinary arrays with independent snapshots', () => {
    const first = cpus();
    const second = cpus();
    assert(Array.isArray(first));
    equal(first.length, Object.keys(first).length);
    if (first.length === 0 || second.length === 0) return;

    // Inspection and cloning read descriptors, so elements must be data properties.
    const descriptor = Object.getOwnPropertyDescriptor(first, 0);
    equal(typeof descriptor.value, 'object');
    equal(descriptor.writable, true);
    equal(descriptor.enumerable, true);
    equal(descriptor.configurable, true);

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

test('os functions and constants have Node shapes', () => {
    const exported = Object.keys(os);

    equal(
        exported.join(),
        'arch,availableParallelism,cpus,endianness,freemem,getPriority,homedir,hostname,' +
            'loadavg,networkInterfaces,platform,release,setPriority,tmpdir,totalmem,type,' +
            'userInfo,uptime,version,machine,constants,EOL,devNull',
    );

    for (const name of exported) {
        if (typeof os[name] === 'function') {
            assert(!/^os[A-Z]/.test(os[name].name), `${name} exposes ${os[name].name}`);
        }
    }

    equal(os.getPriority.length, 1);
    equal(os.setPriority.length, 2);

    const { constants } = os;

    equal(Object.keys(constants).join(), 'UV_UDP_REUSEADDR,dlopen,errno,signals,priority');

    for (const group of [constants, constants.dlopen, constants.errno, constants.signals]) {
        equal(Object.getPrototypeOf(group), null);
    }

    equal(Object.getPrototypeOf(constants.priority), null);
    equal(Object.isFrozen(constants.signals), true);
    equal(Object.isFrozen(constants.errno), false);
    equal(constants.signals.SIGINT, 2);

    if (process.platform !== 'win32') {
        const signals = Object.keys(constants.signals);

        equal(constants.signals.SIGIOT, constants.signals.SIGABRT);
        equal(signals.indexOf('SIGIOT'), signals.indexOf('SIGABRT') + 1);
        equal(signals[0], 'SIGHUP');
        equal(signals.at(-1), 'SIGSYS');
        assert(!('RTLD_FIRST' in constants.dlopen));
        assert(!('ENOTRECOVERABLE' in constants.errno));
    }
});

test('os reports failed system calls as SystemErrors', () => {
    let error;

    try {
        os.getPriority(2 ** 31 - 1);
    } catch (caught) {
        error = caught;
    }

    assert(error instanceof Error);
    equal(error.name, 'SystemError');
    equal(error.code, 'ERR_SYSTEM_ERROR');
    equal(error.syscall, 'uv_os_getpriority');
    equal(error.info.syscall, 'uv_os_getpriority');
    equal(error.errno, error.info.errno);
    equal(Object.keys(error).join(), 'code,info,errno,syscall');
    equal(
        error.message,
        `A system error occurred: uv_os_getpriority returned ${error.info.code} ` +
            `(${error.info.message})`,
    );
    equal(String(error), `SystemError [ERR_SYSTEM_ERROR]: ${error.message}`);

    if (process.platform !== 'win32') {
        equal(error.info.code, 'ESRCH');
        equal(error.info.message, 'no such process');
    }
});

test('os.homedir uses a set home variable even when it is empty', () => {
    const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const previous = process.env[key];

    try {
        process.env[key] = '';
        // On Windows, Node's libuv treats an empty USERPROFILE as unset and then fails
        // with ENOENT, so only POSIX has a defined result for an empty variable.
        if (process.platform !== 'win32') equal(os.homedir(), '');
        process.env[key] = '/custom/home';
        equal(os.homedir(), '/custom/home');
        delete process.env[key];
        equal(os.homedir(), os.userInfo().homedir);
    } finally {
        if (previous === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = previous;
        }
    }
});
