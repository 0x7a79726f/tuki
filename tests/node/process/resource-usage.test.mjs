import process, { resourceUsage } from 'node:process';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('process.resourceUsage exposes process-wide resource counters', () => {
    equal(resourceUsage, process.resourceUsage);
    equal(resourceUsage, globalThis.process.resourceUsage);

    const before = resourceUsage();
    const after = resourceUsage();

    equal(
        Object.keys(before).join(','),
        'userCPUTime,systemCPUTime,maxRSS,sharedMemorySize,unsharedDataSize,unsharedStackSize,minorPageFault,majorPageFault,swappedOut,fsRead,fsWrite,ipcSent,ipcReceived,signalsCount,voluntaryContextSwitches,involuntaryContextSwitches',
    );

    for (const value of Object.values(before)) {
        assert(Number.isInteger(value) && value >= 0, 'nonnegative integer resource counter');
    }

    assert(before.maxRSS > 0, 'peak resident memory in KiB');
    assert(after.maxRSS >= before.maxRSS, 'peak resident memory is nondecreasing');
    assert(after.userCPUTime >= before.userCPUTime, 'user CPU time is nondecreasing');
    assert(after.systemCPUTime >= before.systemCPUTime, 'system CPU time is nondecreasing');
    assert(before !== after, 'each call returns a new object');
});
