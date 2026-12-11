import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
Object.defineProperty(SyntaxError.prototype, 'name', {
    get() {
        throw new Error('Format detection read user-modified error properties');
    },
});

equal((await import('probe')).default, 42);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
