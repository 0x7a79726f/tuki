import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let error;
try {
    await import('./unsupported.wasm');
} catch (caught) {
    error = caught;
}
assert(error instanceof WebAssembly.CompileError);
assert(error.message.includes('unsupported.wasm'), error.message);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
