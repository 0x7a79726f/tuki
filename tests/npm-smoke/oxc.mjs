try {
    // oxc wasi import test
    const binding = require('@oxc-parser/binding-wasm32-wasi');
    console.log('[PASS] WASI binding loaded');
    console.log(Object.keys(binding));

    const result = binding.parseSync('example.ts', 'const x: number = 42;');

    console.log(result.program);
} catch (error) {
    console.dir(error, { depth: null });
    console.error(error.stack);
}
