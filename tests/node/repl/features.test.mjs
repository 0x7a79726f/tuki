// META: {"runtimes":["tuki"]}
import { start } from 'node:repl';
import { PassThrough } from 'node:stream';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, assertStrictEquals as equal, assertRejects } from '../../harness/mod.mjs';

function evaluate(server, source) {
    return new Promise((resolve, reject) => {
        server.eval(source + '\n', server.context, 'repl-typescript', (error, value) => {
            if (error) reject(error);
            else resolve(value);
        });
    });
}

test('REPL imports use the runtime loader and its canonical records', async () => {
    const server = start({ input: new PassThrough(), output: new PassThrough(), terminal: false });
    const directory = mkdtempSync(join(tmpdir(), 'tuki-repl-modules-'));

    try {
        equal(
            await evaluate(
                server,
                'import path, { basename as name } from "node:path"; name("/a/b")',
            ),
            'b',
        );
        equal(await evaluate(server, 'path === require("node:path")'), true);
        equal(
            await evaluate(server, 'import * as paths from "node:path"; paths.basename("/a/c")'),
            'c',
        );
        equal(
            await evaluate(
                server,
                'const dynamic = () => import("node:path"); (await dynamic()).default === path',
            ),
            true,
        );

        const filename = join(directory, 'value.mjs');

        writeFileSync(filename, 'export const value = await Promise.resolve({ answer: 42 });\n');
        server.context.filename = filename;
        equal(await evaluate(server, '(await import(filename)).value.answer'), 42);
        equal(
            await evaluate(
                server,
                '(await import(filename)).value === (await import(filename)).value',
            ),
            true,
        );
        await assertRejects(() => evaluate(server, 'import { missing } from "node:path"'), {
            name: 'SyntaxError',
        });
        await assertRejects(() => evaluate(server, 'await import(Symbol("invalid"))'), {
            name: 'TypeError',
        });
        await assertRejects(() => evaluate(server, 'await import("node:path", null)'), {
            name: 'TypeError',
        });
        await assertRejects(() => evaluate(server, 'await import("tuki:node/ops")'), {
            code: 'ERR_ACCESS_DENIED',
        });

        equal(await evaluate(server, 'path.basename("/a/b")'), 'b');
    } finally {
        server.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
