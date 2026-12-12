// META: {"runtimes":["tuki"]}
import { describe, test, assertEquals, assertStrictEquals as equal } from '../../harness/mod.mjs';

// Captured before the test replaces them.
const { defineProperty, getOwnPropertyDescriptor } = Object;
const { setInterval, clearInterval } = globalThis;
const OriginalDOMException = DOMException;

function poison() {
    throw new Error('A replaced intrinsic was used');
}

function replaceAll(replacements) {
    const restores = [];

    for (const [target, key] of replacements) {
        const descriptor = getOwnPropertyDescriptor(target, key);

        defineProperty(target, key, { value: poison, writable: true, configurable: true });
        restores[restores.length] = () => defineProperty(target, key, descriptor);
    }

    return () => {
        for (let index = 0; index < restores.length; index++) {
            restores[index]();
        }
    };
}

describe('events with modified intrinsics', () => {
    test('dispatch and abort use captured intrinsics', async () => {
        // The events module loads the Web IDL conversions on first use, after this point.
        const restore = replaceAll([
            [Array.prototype, 'slice'],
            [Array.prototype, 'indexOf'],
            [Array.prototype, 'splice'],
            [Array.prototype, 'push'],
            [Map.prototype, 'get'],
            [Map.prototype, 'set'],
            [Set.prototype, 'add'],
            [Set.prototype, 'delete'],
            [WeakRef.prototype, 'deref'],
            [Function.prototype, 'call'],
            [Function.prototype, 'apply'],
            [Function.prototype, 'bind'],
            [Reflect, 'apply'],
            [Object, 'defineProperty'],
            [Object, 'freeze'],
            [Math, 'min'],
            [globalThis, 'queueMicrotask'],
            [globalThis, 'DOMException'],
        ]);
        const keepAlive = setInterval(() => {}, 1000);

        try {
            const target = new EventTarget();
            const controller = new AbortController();
            const calls = [];

            const record = (value) => {
                calls[calls.length] = value;
            };

            target.addEventListener('test', (event) => record(event.detail), { once: true });
            target.addEventListener(
                'test',
                { handleEvent: () => record('object') },
                {
                    signal: controller.signal,
                },
            );
            target.dispatchEvent(new CustomEvent('test', { detail: 'detail' }));
            controller.abort();
            target.dispatchEvent(new CustomEvent('test'));

            assertEquals(calls, ['detail', 'object']);
            equal(controller.signal.reason instanceof OriginalDOMException, true);
            equal(new Event('test').isTrusted, false);

            const source = new AbortController();
            const combined = AbortSignal.any([source.signal]);
            let aborted = false;

            combined.onabort = () => {
                aborted = true;
            };
            source.abort();
            equal(aborted, true);

            const timeout = AbortSignal.timeout(1);

            await new Promise((resolve) => {
                timeout.onabort = resolve;
            });

            equal(timeout.reason.name, 'TimeoutError');
        } finally {
            clearInterval(keepAlive);
            restore();
        }
    });
});
