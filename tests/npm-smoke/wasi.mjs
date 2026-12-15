// napi-rs packages built for wasm32-wasip1-threads, which run on node:wasi, emnapi and
// worker threads that share the WebAssembly memory.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// Packages that pick their binding themselves throw instead of falling back to the
// native addon.
process.env.NAPI_RS_FORCE_WASI = 'error';

const require = createRequire(import.meta.url);

function report(name, value) {
    console.log(JSON.stringify({ name, value }));
}

async function check(name, operation) {
    try {
        report(name, await operation());
    } catch (error) {
        report(name, { error: `${error.name}: ${error.message.split('\n')[0]}` });
    }
}

// The real path, as the packages report the files they find.
const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuki-npm-wasi-')));
fs.mkdirSync(path.join(directory, 'src'));
fs.writeFileSync(
    path.join(directory, 'src/index.html'),
    '<div class="flex p-4 text-red-500 hover:bg-blue-200">hi</div>\n',
);
fs.writeFileSync(
    path.join(directory, 'src/a.js'),
    'import { b } from "./b.js";\nexport default () => b * 2;\n',
);
fs.writeFileSync(
    path.join(directory, 'src/b.js'),
    'export const b = 21;\nexport const unused = 1;\n',
);

try {
    const oxcBinding = require('@oxc-parser/binding-wasm32-wasi');

    await check('oxc-parser binding parses synchronously', () => {
        const result = oxcBinding.parseSync('example.ts', 'import a from "a";\nlet = ;', {});

        return {
            imports: result.module.staticImports.map((entry) => entry.moduleRequest.value),
            errors: result.errors.map((error) => error.codeframe),
        };
    });

    await check('oxc-parser parses on WASI worker threads', async () => {
        const { parse } = await import('oxc-parser');
        const sources = ['let a: number = 1;', 'export const b = <T,>(x: T) => x;', 'class C {}'];
        const results = await Promise.all(
            sources.map((source, index) => parse(`file${index}.ts`, source)),
        );

        return results.map((result) => result.program.body.map((node) => node.type));
    });

    await check('Tailwind Oxide scans files through WASI preopens', () => {
        const { Scanner } = require('@tailwindcss/oxide-wasm32-wasi');
        const scanner = new Scanner({
            sources: [{ base: directory, pattern: '**/*', negated: false }],
        });
        const candidates = scanner.scan();

        return {
            candidates: candidates.filter((candidate) => candidate.includes('-')).sort(),
            files: scanner.files.map((file) => path.relative(directory, file)).sort(),
        };
    });

    await check('Rolldown bundles and tree-shakes', async () => {
        const { rolldown } = await import('rolldown');
        const bundle = await rolldown({ input: path.join(directory, 'src/a.js'), cwd: directory });
        const { output } = await bundle.generate({ format: 'esm' });
        await bundle.close();

        return output.map((chunk) => chunk.code);
    });
} finally {
    fs.rmSync(directory, { recursive: true, force: true });
}
