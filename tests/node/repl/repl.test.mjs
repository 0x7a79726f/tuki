import repl, { REPLServer, Recoverable, REPL_MODE_STRICT, start } from 'node:repl';
import bare from 'repl';
import { Interface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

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

function evaluate(server, source) {
    return new Promise((resolve, reject) => {
        server.eval(source + '\n', server.context, 'repl-fixture', (error, value) => {
            if (error) reject(error);
            else resolve(value);
        });
    });
}

test('repl imports and requires share one module and callable constructor', () => {
    const require = createRequire(import.meta.url);

    equal(repl, bare);
    equal(require('node:repl'), repl);
    equal(require('repl'), repl);
    equal(repl.REPLServer, REPLServer);

    for (const construct of [
        (options) => REPLServer(options),
        (options) => new REPLServer(options),
    ]) {
        const server = construct({ input: new PassThrough(), output: new PassThrough() });

        assert(server instanceof REPLServer);
        assert(server instanceof Interface);
        equal(server.getPrompt(), '> ');
        server.close();
    }
});

test('REPL contexts persist declarations and remain independent', async () => {
    const first = session();
    const second = session();

    try {
        equal(await evaluate(first.server, 'let count = 2'), undefined);
        equal(await evaluate(first.server, 'count += 3'), 5);
        equal(await evaluate(first.server, '({ count })').then((value) => value.count), 5);
        equal(await evaluate(second.server, 'typeof count'), 'undefined');
        equal(await evaluate(first.server, 'globalThis === global'), true);
        equal(await evaluate(first.server, 'fs === require("node:fs")'), true);

        first.server.context.external = 7;
        equal(await evaluate(first.server, 'external'), 7);

        let reset;

        first.server.once('reset', (context) => {
            reset = context;
        });
        first.server.resetContext();
        equal(reset, first.server.context);
        equal(await evaluate(first.server, 'typeof count'), 'undefined');
        equal(await evaluate(first.server, 'typeof external'), 'undefined');
    } finally {
        first.server.close();
        second.server.close();
    }
});

test('REPL await preserves declarations, closures, destructuring and loop scope', async () => {
    const { server } = session();

    try {
        equal(
            await evaluate(
                server,
                'const { value: [number = 1] } = await Promise.resolve({ value: [4] }); number',
            ),
            4,
        );
        equal(await evaluate(server, 'number + 1'), 5);
        equal(await evaluate(server, 'await 0; function next() { return number + 2; }'), undefined);
        equal(await evaluate(server, 'next()'), 6);
        equal(
            await evaluate(server, 'await 0; class Counter { value() { return number; } }'),
            undefined,
        );
        equal(await evaluate(server, 'new Counter().value()'), 4);
        equal(
            await evaluate(
                server,
                'var sum = 0; for await (const item of [1, 2]) { sum += item; } sum',
            ),
            3,
        );
        equal(await evaluate(server, 'typeof item'), 'undefined');
        equal(await evaluate(server, 'number'), 4);

        let result;

        await new Promise((resolve, reject) => {
            server.eval(
                'await 0; Promise.resolve(9)',
                server.context,
                'repl-fixture',
                (error, value) => {
                    if (error) reject(error);
                    else {
                        result = value;
                        resolve();
                    }
                },
            );
        });
        equal(typeof result.then, 'function');
        equal(await result, 9);
    } finally {
        server.close();
    }
});

test('REPL supplied streams process multiline input and continue after errors', async () => {
    const { input, server, output } = session();
    const exited = new Promise((resolve) => server.once('exit', resolve));

    input.end(
        'function add(a, b) {\nreturn a + b;\n}\nadd(2, 3)\nthrow new Error("broken")\n_error.message\n7\n_ + 1\n',
    );
    await exited;
    await setImmediate();

    const text = output();

    assert(text.includes('| '), text);
    assert(text.includes('5\n> Uncaught Error: broken'), text);
    assert(text.includes("'broken'\n> 7\n> 8\n"), text);
    equal(server.closed, true);
    equal(input.listenerCount('data'), 0);
});

test('custom evaluators receive unchanged source and can request continuation', async () => {
    const calls = [];
    const { input, server, output } = session({
        eval(source, context, filename, callback) {
            calls.push({ source, context, filename, receiver: this });

            if (source === 'first\n') callback(new Recoverable(new SyntaxError('more')));
            else callback(null, source.toUpperCase());
        },
        writer: (value) => '[' + value.replaceAll('\n', '|') + ']',
    });
    const exited = new Promise((resolve) => server.once('exit', resolve));

    input.end('first\nsecond\n');
    await exited;
    await setImmediate();

    equal(calls.length, 2);
    equal(calls[1].source, 'first\nsecond\n');
    equal(calls[0].context, server.context);
    equal(calls[0].receiver, server);
    equal(typeof calls[0].filename, 'string');
    assert(output().includes('[FIRST|SECOND|]'), output());
});

test('custom commands, prompts and buffered command cancellation', async () => {
    const { input, server, output } = session();

    server.defineCommand('greet', {
        help: 'Print a greeting',
        action(name) {
            this.output.write('hello ' + name + '\n');
            this.setPrompt('ready> ');
            this.displayPrompt();
        },
    });
    const exited = new Promise((resolve) => server.once('exit', resolve));

    input.end('function pending() {\n.break\n.greet reader\n2 + 2\n');
    await exited;
    await setImmediate();

    assert(output().includes('hello reader\nready> 4\nready> '), output());
    assertThrows(() => server.defineCommand('invalid', {}), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('REPL reports awaited rejections and strict mode errors through its output', async () => {
    const { input, server, output } = session({ replMode: REPL_MODE_STRICT });
    const exited = new Promise((resolve) => server.once('exit', resolve));

    input.write('undeclaredReplValue = 1\n');
    await setImmediate();
    input.write('await Promise.reject(new TypeError("rejected"))\n');
    await setImmediate();
    input.end('_error.message\n8\n');
    await exited;
    await setImmediate();

    assert(output().includes('Uncaught ReferenceError:'), output());
    assert(output().includes('Uncaught TypeError: rejected'), output());
    assert(output().includes("'rejected'\n> 8\n"), output());
});
