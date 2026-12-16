// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('compiled builtin stacks map back to typescript', async () => {
    let stack;

    try {
        queueMicrotask(null);
    } catch (error) {
        stack = error.stack;

        equal(error.name, 'TypeError');
    }

    assert(stack.includes('crates/tuki-core/src/js/core/microtasks.ts:8:15'), stack);
    assert(stack.includes('queueMicrotask'), stack);
    assert(!stack.includes('OUT_DIR'), stack);

    const { Console } = await import('console');
    let constructorStack;

    try {
        new Console();
    } catch (error) {
        constructorStack = error.stack;
    }

    assert(constructorStack.includes('extensions/console/js/console.ts:'), constructorStack);

    const { Writable } = await import('stream');
    let trace;
    const logger = new Console(
        new Writable({
            write(chunk, _encoding, callback) {
                trace = String(chunk);
                callback();
            },
        }),
    );

    logger.trace('trace marker');

    assert(trace.includes('trace marker'), trace);
    assert(trace.includes('compiled-builtin-stacks-map-back-to-typescript.test.mjs:'), trace);
});
