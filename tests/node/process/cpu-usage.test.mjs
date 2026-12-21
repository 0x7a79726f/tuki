import process, { cpuUsage } from 'node:process';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

function assertCode(callback, Constructor, code, message) {
    const error = assertThrows(callback, Constructor);

    equal(error.code, code);
    equal(error.message, message);
}

test('process.cpuUsage reports process CPU time in microseconds', () => {
    equal(cpuUsage, process.cpuUsage);
    equal(cpuUsage.name, 'cpuUsage');
    equal(cpuUsage.length, 1);

    const before = cpuUsage();
    const deadline = Date.now() + 2000;
    let after = cpuUsage();

    // Spend CPU time until the user time advances. Windows updates it in clock ticks of
    // about 15.6 ms, so a fixed short loop can end before the next tick.
    while (after.user === before.user && Date.now() < deadline) {
        after = cpuUsage();
    }

    equal(Object.keys(before).join(','), 'user,system');
    assert(Number.isInteger(before.user) && before.user >= 0, 'user time is a nonnegative integer');
    assert(
        Number.isInteger(before.system) && before.system >= 0,
        'system time is a nonnegative integer',
    );
    assert(after.user > before.user, 'user time advances');
    assert(after.system >= before.system, 'system time is nondecreasing');
});

test('process.cpuUsage subtracts a previous result', () => {
    const start = cpuUsage();
    const elapsed = cpuUsage(start);
    const now = cpuUsage();

    assert(elapsed.user >= 0 && elapsed.user <= now.user - start.user, 'user difference');
    assert(elapsed.system >= 0 && elapsed.system <= now.system - start.system, 'system difference');

    // Falsy arguments mean no previous result.
    equal(Object.keys(cpuUsage(0)).join(','), 'user,system');
    assert(cpuUsage(null).user >= start.user, 'null reads the current usage');
});

test('process.cpuUsage validates the previous result like Node', () => {
    assertCode(
        () => cpuUsage(5),
        TypeError,
        'ERR_INVALID_ARG_TYPE',
        'The "prevValue" argument must be of type object. Received type number (5)',
    );
    assertCode(
        () => cpuUsage({ user: 'a', system: 0 }),
        TypeError,
        'ERR_INVALID_ARG_TYPE',
        `The "prevValue.user" property must be of type number. Received type string ('a')`,
    );
    assertCode(
        () => cpuUsage({ user: -1, system: 0 }),
        RangeError,
        'ERR_INVALID_ARG_VALUE',
        "The property 'prevValue.user' is invalid. Received -1",
    );
    assertCode(
        () => cpuUsage({ user: 1, system: NaN }),
        RangeError,
        'ERR_INVALID_ARG_VALUE',
        "The property 'prevValue.system' is invalid. Received NaN",
    );
    assertCode(
        () => cpuUsage({ user: 1, system: Number.MAX_SAFE_INTEGER + 2 }),
        RangeError,
        'ERR_INVALID_ARG_VALUE',
        "The property 'prevValue.system' is invalid. Received 9007199254740992",
    );
});
