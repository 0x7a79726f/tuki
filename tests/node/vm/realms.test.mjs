import vm from 'node:vm';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('contexts preserve lexical declarations and export mutations after exceptions', () => {
    const sandbox = vm.createContext({ count: 0 });
    const script = new vm.Script('count++; count', { filename: 'counter.js' });
    equal(script.runInContext(sandbox), 1);
    equal(script.runInContext(sandbox), 2);
    vm.runInContext('let lexical = 3', sandbox);
    equal(vm.runInContext('++lexical', sandbox), 4);
    assertThrows(() => vm.runInContext('count = 7; throw new Error("marker")', sandbox), {
        message: 'marker',
    });
    equal(sandbox.count, 7);
    equal(vm.runInContext('typeof process', sandbox), 'undefined');
    equal(vm.runInContext('Array', sandbox) === Array, false);
    equal(Array.isArray(vm.runInContext('[]', sandbox)), true);
});

test('direct contexts keep live function mutations and independent intrinsics', () => {
    const first = vm.createContext(vm.constants.DONT_CONTEXTIFY);
    const second = vm.createContext(vm.constants.DONT_CONTEXTIFY);
    first.count = 0;
    const increment = vm.compileFunction('return ++count', [], { parsingContext: first });
    equal(increment(), 1);
    equal(first.count, 1);
    equal(vm.runInContext('globalThis', first), first);
    equal(vm.runInContext('typeof count', second), 'undefined');
    vm.runInContext('Function = () => { throw new Error("modified") }', first);
    const double = vm.compileFunction('return value * 2', ['value'], { parsingContext: first });
    equal(double(4), 8);
    equal(double instanceof Function, false);
});

test('nested execution in the same context preserves outer mutations', () => {
    const sandbox = vm.createContext({ count: 0 });
    sandbox.reenter = () => vm.runInContext('count += 2', sandbox);
    equal(vm.runInContext('count++; reenter(); count++', sandbox), 3);
    equal(sandbox.count, 4);
});

test('separate contexts remain usable after repeated allocations and exceptions', () => {
    const contexts = Array.from({ length: 12 }, (_, value) => vm.createContext({ value }));
    const scripts = contexts.map((context) => vm.runInContext('() => value', context));
    for (let index = 0; index < contexts.length; index++) {
        const result = vm.runInContext(
            'Array.from({ length: 1000 }, (_, n) => ({ n }))',
            contexts[index],
        );
        equal(result.length, 1000);
        equal(scripts[index](), index);
    }
    for (let index = 0; index < contexts.length; index++) {
        equal(vm.runInContext('value', contexts[index]), index);
    }
});
