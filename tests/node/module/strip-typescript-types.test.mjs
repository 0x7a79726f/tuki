// META: {"typescript":true}
import { stripTypeScriptTypes } from 'node:module';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

function strip(code, options) {
    return stripTypeScriptTypes(code, options);
}

test('strip mode replaces types with whitespace', () => {
    const cases = [
        ['const a: number = 1;', 'const a         = 1;'],
        [
            'function f<T>(x: T, y?: string): T { return x as T; }',
            'function f   (x   , y         )    { return x     ; }',
        ],
        [
            'interface A { x: number }\ntype B = string;\nlet c = d!;',
            '                         \n                \nlet c = d ;',
        ],
        ['import { type Y, z } from "y";', 'import {         z } from "y";'],
        ['export abstract class A {}', 'export          class A {}'],
        ['class Y { a!: number; b?: string }', 'class Y { a         ; b          }'],
        ['let a = b\ntype X = 1\n(c)', 'let a = b\n;         \n(c)'],
        ['let u = x as unknown as string\n(y)', 'let u = x            ;        \n(y)'],
        ['declare enum Q {}', '                 '],
    ];

    for (const [input, output] of cases) {
        equal(strip(input), output, input);
    }

    equal(strip('let a: 1;', { sourceUrl: 'a.ts' }), 'let a   ;\n\n//# sourceURL=a.ts');
});

test('strip mode rejects syntax with runtime semantics', () => {
    for (const code of [
        'enum E { A }',
        'namespace N { export const a = 1 }',
        'class P { constructor(private a: number) {} }',
        'import x = require("x");',
        'export = 1;',
        'let v = <number>w;',
    ]) {
        const error = assertThrows(() => strip(code), SyntaxError, code);

        equal(error.code, 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX', code);
    }

    const error = assertThrows(() => strip('let bad: = 1'), SyntaxError);
    equal(error.code, 'ERR_INVALID_TYPESCRIPT_SYNTAX');
});

test('transform mode compiles TypeScript and keeps value imports', () => {
    const enumOutput = strip('enum E { A }', { mode: 'transform' });
    const E = new Function(`${enumOutput}; return E;`)();

    equal(E.A, 0);
    equal(E[0], 'A');

    const imports = strip('import { X } from "x"; let a: X;', { mode: 'transform' });
    assert(imports.includes('import { X } from "x"'), imports);

    const mapped = strip('const a: number = 1;', {
        mode: 'transform',
        sourceMap: true,
        sourceUrl: 'a.ts',
    });
    const [code, comment] = mapped.split('\n\n//# sourceMappingURL=');
    const map = JSON.parse(atob(comment.slice(comment.indexOf('base64,') + 7)));

    equal(code.trim(), 'const a = 1;');
    equal(map.sources[0], 'a.ts');
    equal(map.mappings, 'AAAA,MAAM,IAAY');
});

test('options are validated like Node', () => {
    assertThrows(() => strip(1), { code: 'ERR_INVALID_ARG_TYPE' });
    assertThrows(() => strip('a', null), { code: 'ERR_INVALID_ARG_TYPE' });
    assertThrows(() => strip('a', { mode: 'x' }), { code: 'ERR_INVALID_ARG_VALUE' });
    assertThrows(() => strip('a', { sourceMap: true }), { code: 'ERR_INVALID_ARG_VALUE' });
    assertThrows(() => strip('a', { sourceUrl: 1 }), { code: 'ERR_INVALID_ARG_TYPE' });
    equal(stripTypeScriptTypes.length, 1);
});
