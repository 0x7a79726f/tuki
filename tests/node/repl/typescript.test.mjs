// META: {"runtimes":["tuki"],"typescript":true}
import { start } from 'node:repl';
import { PassThrough } from 'node:stream';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('REPL transforms TypeScript declarations and awaited initializers', async () => {
    const server = start({ input: new PassThrough(), output: new PassThrough(), terminal: false });
    const evaluate = (source) =>
        new Promise((resolve, reject) => {
            server.eval(source + '\n', server.context, 'repl-typescript', (error, value) => {
                if (error) reject(error);
                else resolve(value);
            });
        });

    try {
        equal(await evaluate('interface Result { value: number }'), undefined);
        equal(await evaluate('let typed: Result = { value: 4 }; typed.value'), 4);
        equal(
            await evaluate('const next: number = await Promise.resolve(typed.value + 1); next'),
            5,
        );
        equal(await evaluate('typed.value + next'), 9);
    } finally {
        server.close();
    }
});
