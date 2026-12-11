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
    let trace;
    const logger = new Console(undefined, (text) => {
        trace = text;
    });

    logger.trace('trace marker');

    assert(trace.includes('trace marker'), trace);
    assert(trace.includes('extensions/console/js/console.ts:'), trace);
    assert(trace.includes('compiled-builtin-stacks-map-back-to-typescript.test.mjs:'), trace);
});
