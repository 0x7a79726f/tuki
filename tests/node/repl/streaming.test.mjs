// META: {"runtimes":["tuki"]}
import { start } from 'node:repl';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

function session(options = {}) {
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';

    output.on('data', (chunk) => {
        text += chunk.toString();
    });

    const server = start({ input, output, terminal: false, useColors: false, ...options });

    return { input, server, output: () => text };
}

test('REPL input queued after await finishes before EOF exits', async () => {
    const { input, server, output } = session({ ignoreUndefined: true });
    const exited = new Promise((resolve) => server.once('exit', resolve));

    input.end(
        'let answer = await new Promise(resolve => setTimeout(resolve, 1, 20))\nanswer + 2\n',
    );
    await exited;
    await setImmediate();

    assert(output().includes('22\n'), output());
});

test('explicit close ignores late custom evaluation results', async () => {
    let finish;
    const pending = session({
        eval(_source, _context, _filename, callback) {
            finish = callback;
        },
    });

    pending.input.write('pending\n');
    await setImmediate();
    pending.server.close();
    finish(null, 'late');
    await setImmediate();
    equal(pending.output().includes('late'), false);
});

test('REPL cancellation ignores stale completions and preserves later input', async () => {
    const { input, server, output } = session();
    let finish;

    server.context.pending = new Promise((resolve) => {
        finish = resolve;
    });
    input.write('await pending\n');
    await setImmediate();
    server.emit('SIGINT');
    input.write('10 + 2\n');
    await setImmediate();
    finish('stale-result');
    await setImmediate();
    server.close();

    assert(output().includes('12\n'), output());
    equal(output().includes('stale-result'), false);
});

test('REPL loads and saves sessions and persists history', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'tuki-repl-files-'));
    const { input, server, output } = session();

    try {
        const source = join(directory, 'source.js');
        const saved = join(directory, 'saved.js');
        const history = join(directory, 'history');

        writeFileSync(source, 'function double(value) {\nreturn value * 2;\n}\n');
        await new Promise((resolve, reject) => {
            server.setupHistory(history, (error, result) => {
                if (error) reject(error);
                else resolve(result);
            });
        });
        server.history = ['double(4)'];
        server.emit('history', server.history);
        const exited = new Promise((resolve) => server.once('exit', resolve));

        input.end(`.load ${source}\ndouble(4)\n.save ${saved}\n`);
        await exited;
        await setImmediate();

        assert(output().includes('8\n'), output());
        assert(readFileSync(saved, 'utf8').includes('function double(value)'), output());
        equal(readFileSync(history, 'utf8'), 'double(4)\n');
    } finally {
        server.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
