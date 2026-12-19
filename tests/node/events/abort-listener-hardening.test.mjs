// META: {"runtimes":["tuki"]}
import { addAbortListener } from 'node:events';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('addAbortListener ignores shadowed signal methods and getters', () => {
    const controller = new AbortController();
    const signal = controller.signal;
    Object.defineProperty(signal, 'aborted', {
        get() {
            throw new Error('shadowed');
        },
    });
    signal.removeEventListener = () => {
        throw new Error('shadowed');
    };
    let calls = 0;
    const disposable = addAbortListener(signal, () => calls++);
    disposable[Symbol.dispose]();
    controller.abort();
    equal(calls, 0);
});
