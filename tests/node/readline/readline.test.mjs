import readline, {
    createInterface,
    Interface,
    emitKeypressEvents,
    cursorTo,
    moveCursor,
    clearLine,
    clearScreenDown,
} from 'node:readline';
import bare from 'readline';
import promises, { Readline } from 'node:readline/promises';
import barePromises from 'readline/promises';
import { PassThrough } from 'node:stream';
import { Buffer } from 'node:buffer';
import { createRequire, isBuiltin } from 'node:module';
import {
    test,
    assert,
    assertStrictEquals as equal,
    assertRejects,
    assertThrows,
} from '../../harness/mod.mjs';

test('readline module identities and registration', () => {
    equal(readline, bare);
    equal(readline.promises, promises);
    equal(promises, barePromises);
    const require = createRequire(import.meta.url);
    equal(require('readline'), readline);
    equal(require('node:readline/promises'), promises);
    assert(isBuiltin('node:readline'));
    assert(isBuiltin('readline/promises'));
});

test('line splitting across chunks, UTF-8 boundaries and EOF', async () => {
    const input = new PassThrough();
    const rl = createInterface({ input, crlfDelay: Infinity });
    assert(rl instanceof Interface);
    const lines = [];
    const closed = new Promise((resolve) => rl.on('close', resolve));
    rl.on('line', (line) => lines.push(line));
    input.write(Buffer.from([0xf0, 0x9f]));
    input.write(Buffer.from([0x98, 0x80, 13]));
    input.write('\n\none\rtwo');
    input.end('\nlast');
    await closed;
    equal(JSON.stringify(lines), JSON.stringify(['😀', '', 'one', 'two', 'last']));
    equal(input.listenerCount('data'), 0);
});

test('callback question consumes one line and restores prompt', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.on('data', (chunk) => {
        written += chunk.toString();
    });
    const rl = createInterface({ input, output, prompt: 'ready> ' });
    const answer = new Promise((resolve) => rl.question('Name? ', resolve));
    input.write('Tuki\n');
    equal(await answer, 'Tuki');
    equal(rl.getPrompt(), 'ready> ');
    equal(written, 'Name? ');
    rl.close();
    rl.close();
    equal(input.listenerCount('data'), 0);
});

test('promise question cancellation and reuse', async () => {
    const input = new PassThrough();
    const rl = promises.createInterface({ input });
    const controller = new AbortController();
    const question = rl.question('cancel? ', { signal: controller.signal });
    controller.abort();
    await assertRejects(() => question, { name: 'AbortError', code: 'ABORT_ERR' });
    const answer = rl.question('again? ');
    input.write('yes\n');
    equal(await answer, 'yes');
    rl.close();
    await assertRejects(() => rl.question('closed?'), { code: 'ERR_USE_AFTER_CLOSE' });
});

test('async iteration stops on early return and removes line listeners', async () => {
    const input = new PassThrough();
    const rl = createInterface({ input });
    const seen = [];
    const consuming = (async () => {
        for await (const line of rl) {
            seen.push(line);
            if (line === 'two') break;
        }
    })();
    input.write('one\ntwo\n');
    await consuming;
    equal(seen.join(','), 'one,two');
    equal(rl.listenerCount('line'), 0);
    rl.close();
    equal(input.isPaused(), true);
});

function applyTerminalOutput(columns, output) {
    const rows = [''];
    let row = 0;
    let col = 0;

    function ensure(target) {
        while (rows.length <= target) rows.push('');
    }

    function writeText(text) {
        for (const character of text) {
            if (character === '\r') {
                col = 0;
                continue;
            }
            if (character === '\n') {
                row++;
                col = 0;
                ensure(row);
                continue;
            }
            ensure(row);
            const current = rows[row];
            rows[row] = current.slice(0, col) + character + current.slice(col + 1);
            col++;
            if (col >= columns) {
                row++;
                col = 0;
                ensure(row);
            }
        }
    }

    for (let index = 0; index < output.length;) {
        if (output[index] === '\x1b' && output[index + 1] === '[') {
            let cursor = index + 2;
            while (cursor < output.length && (output[cursor] < '@' || output[cursor] > '~')) {
                cursor++;
            }
            const body = output.slice(index + 2, cursor);
            const command = output[cursor];
            const amount = body === '' ? 1 : Number(body.split(';')[0] || '1');
            if (command === 'A') row = Math.max(0, row - amount);
            else if (command === 'B') {
                row += amount;
                ensure(row);
            } else if (command === 'G') col = Math.max(0, amount - 1);
            else if (command === 'K') {
                ensure(row);
                if (body === '2' || body === '') rows[row] = '';
                else if (body === '0') rows[row] = rows[row].slice(0, col);
                else if (body === '1') rows[row] = ' '.repeat(col) + rows[row].slice(col);
            } else if (command === 'J') {
                ensure(row);
                rows[row] = rows[row].slice(0, col);
                rows.length = row + 1;
            }
            index = cursor + 1;
            continue;
        }
        writeText(output[index]);
        index++;
    }

    const visible = [];
    for (let index = 0; index < rows.length; index++) {
        visible.push(rows[index].replace(/\s+$/u, ''));
    }
    while (visible.length > 1 && visible[visible.length - 1] === '') {
        visible.pop();
    }
    return visible;
}

test('wrapped terminal input redraws without duplicating the prompt', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.columns = 20;
    output.resume();
    output.on('data', (chunk) => {
        written += chunk.toString();
    });
    const rl = createInterface({ input, output, terminal: true, prompt: '> ' });
    rl.prompt();
    const pasted =
        "const { AsyncLocalStorage } = require('node:async_hooks'); const s = new AsyncLocalStorage();";
    rl.write(pasted);
    await new Promise((resolve) => setImmediate(resolve));
    const visible = applyTerminalOutput(20, written).join('\n');
    equal(visible.split('> ').length - 1, 1, visible);
    assert(visible.replaceAll('\n', '').includes('AsyncLocalStorage'), visible);
    equal(rl.line, pasted);
    rl.close();
});

test('terminal editing and history', () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const rl = promises.createInterface({ input, output, terminal: true });
    const lines = [];
    rl.on('line', (line) => lines.push(line));
    rl.write('ac');
    rl.write(null, { name: 'left' });
    rl.write('b');
    rl.write(null, { name: 'return' });
    rl.write(null, { name: 'up' });
    rl.write(null, { name: 'end' });
    rl.write('!');
    rl.write(null, { name: 'return' });
    equal(lines.join(','), 'abc,abc!');
    equal(rl.history[0], 'abc!');
    rl.close();
});

test('keypress decoding across ANSI and UTF-8 chunks', async () => {
    const input = new PassThrough();
    emitKeypressEvents(input);
    emitKeypressEvents(input);
    const keys = [];
    const done = new Promise((resolve) =>
        input.on('keypress', (character, key) => {
            keys.push([character, key.name, key.ctrl]);
            if (keys.length === 3) resolve();
        }),
    );
    input.write('\x1b[');
    input.write('A');
    input.write('\x03');
    input.write(Buffer.from([0xf0, 0x9f]));
    input.end(Buffer.from([0x98, 0x80]));
    await done;
    equal(keys[0][1], 'up');
    equal(keys[1][1], 'c');
    equal(keys[1][2], true);
    equal(keys[2][0], '😀');
});

test('cursor helpers and committed or rolled back actions', async () => {
    const output = new PassThrough();
    let written = '';
    output.on('data', (chunk) => {
        written += chunk.toString();
    });
    cursorTo(output, 2, 3);
    moveCursor(output, -2, 1);
    clearLine(output, 0);
    clearScreenDown(output);
    const batch = new Readline(output);
    batch.cursorTo(1).clearLine(-1).rollback();
    batch.cursorTo(4).moveCursor(0, -1);
    await batch.commit();
    equal(written, '\x1b[4;3H\x1b[2D\x1b[1B\x1b[2K\x1b[0J\x1b[5G\x1b[1A');
});

test('questions without callbacks are ignored and writing after close throws', () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.on('data', (chunk) => {
        written += chunk;
    });
    const rl = createInterface({ input, output });
    equal(rl.question('ignored'), undefined);
    equal(rl.question('ignored', 123), undefined);
    equal(written, '');
    rl.close();
    assertThrows(() => rl.write('late'), { code: 'ERR_USE_AFTER_CLOSE' });
});
