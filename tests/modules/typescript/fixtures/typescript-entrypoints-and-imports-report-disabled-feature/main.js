import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let diagnostic;

try {
    await import('./disabled.ts');
} catch (error) {
    diagnostic = error.message;
}

assert(diagnostic.includes('Runtime TypeScript support is disabled'), diagnostic);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
