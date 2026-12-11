import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
const url = import.meta.url.replace(/main\.js$/, 'space%20%C3%BC%20%23%3F.mjs');
const first = await import(url);
const same = await import('./space%20%C3%BC%20%23%3F.mjs');
const queried = await import(url + '?version=1');
const queriedAgain = await import(url + '?version=1');
const fragmented = await import(url + '#fragment');

equal(first.instance, same.instance);
equal(queried.instance, queriedAgain.instance);
assert(first.instance !== queried.instance);
assert(first.instance !== fragmented.instance);
equal(globalThis.evaluations, 3);
equal(first.url, url);
equal(queried.url, url + '?version=1');

for (const invalid of ['file:///tmp/encoded%2fpath.js', 'file://wrong-host/x.mjs']) {
    let caught;

    try {
        await import(invalid);
    } catch (error) {
        caught = error;
    }

    assert(caught instanceof Error);
}
console.log('@@TUKI_SCENARIO_COMPLETE@@');
