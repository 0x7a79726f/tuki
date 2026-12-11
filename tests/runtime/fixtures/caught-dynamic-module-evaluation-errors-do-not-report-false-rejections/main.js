import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
for (const name of ['./reject.js', './throw.js']) {
    let caught = false;

    try {
        await import(name);
    } catch (error) {
        caught = true;

        assert(error.message.includes('module'));
    }

    assert(caught);
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
