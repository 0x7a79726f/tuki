import { AsyncResource, createHook } from 'node:async_hooks';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('enable and disable during hook dispatch apply after the outermost call', () => {
    const seen = [];
    const later = createHook({
        init(id, type) {
            seen.push('later:' + type);
        },
    });
    const current = createHook({
        init(id, type) {
            seen.push('current:' + type);
            if (type === 'outer') {
                current.disable();
                later.enable();
                new AsyncResource('inner');
            }
        },
    });

    current.enable();
    new AsyncResource('outer');
    new AsyncResource('after');
    later.disable();

    equal(JSON.stringify(seen), JSON.stringify(['current:outer', 'current:inner', 'later:after']));
});

test('disabling the last init hook still delivers nested init events', () => {
    const seen = [];
    const hook = createHook({
        init(id, type) {
            seen.push(type);
            if (type === 'outer') {
                hook.disable();
                new AsyncResource('inner');
            }
        },
    });

    hook.enable();
    new AsyncResource('outer');
    new AsyncResource('later');

    equal(JSON.stringify(seen), JSON.stringify(['outer', 'inner']));
});

test('enabling an init hook during before does not emit nested init', () => {
    const seen = [];
    const initHook = createHook({
        init(id, type) {
            if (type === 'nested' || type === 'later') seen.push('init:' + type);
        },
    });
    const beforeHook = createHook({
        before() {
            seen.push('before');
            initHook.enable();
            new AsyncResource('nested');
        },
    });

    beforeHook.enable();
    const outer = new AsyncResource('outer');
    outer.runInAsyncScope(() => {});
    new AsyncResource('later');
    initHook.disable();
    beforeHook.disable();

    equal(JSON.stringify(seen), JSON.stringify(['before', 'init:later']));
});
