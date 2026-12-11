import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let diagnostic;

try {
    await import('./broken.ts');
} catch (error) {
    diagnostic = error.message;
}

assert(diagnostic.includes('broken.ts:2:15:'), diagnostic);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
