console.log({
    name: 'Tuki',
    version: '0.1.0',
    native: true,
    engine: {
        name: 'QuickJS',
        jit: false,
    },
    map: new Map([
        ['foo', 123],
        ['bar', 456],
    ]),
    set: new Set([1, 2, 3]),
    fn: function hello() {},
    pending: undefined,
});

const circular = {};

circular.self = circular;

console.log(circular);

console.dir('Hello', { colors: false });
