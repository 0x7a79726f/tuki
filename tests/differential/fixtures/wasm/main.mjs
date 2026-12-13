// Numeric calls and memory grow are compared with Node by the differential runner.
const code = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100,
    100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11,
]);
const { module, instance } = await WebAssembly.instantiate(code);
console.log(
    JSON.stringify({
        valid: WebAssembly.validate(code),
        imports: WebAssembly.Module.imports(module),
        exports: WebAssembly.Module.exports(module),
        add: instance.exports.add(20, 22),
        overflow: instance.exports.add(2147483647, 1),
        length: instance.exports.add.length,
        frozen: Object.isFrozen(instance.exports),
    }),
);
const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
const previous = memory.buffer;
new Uint8Array(previous)[0] = 99;
console.log(
    memory.grow(1),
    previous.byteLength,
    memory.buffer.byteLength,
    new Uint8Array(memory.buffer)[0],
);
const table = new WebAssembly.Table({ element: 'anyfunc', initial: 1 });
table.set(0, instance.exports.add);
console.log(table.get(0) === instance.exports.add, table.get(0)(9, 10));
