import {
    describe,
    test,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

function nextAbort(signal) {
    return new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(signal.reason), { once: true });
    });
}

// Timeout signals do not keep the runtime alive, so a pending timer keeps the test running.
async function withKeepAlive(operation) {
    const keepAlive = setInterval(() => {}, 1000);

    try {
        return await operation();
    } finally {
        clearInterval(keepAlive);
    }
}

describe('AbortSignal.timeout', () => {
    test('returns a signal that aborts with a TimeoutError', async () => {
        const signal = AbortSignal.timeout(5);

        equal(signal.aborted, false);

        const reason = await withKeepAlive(() => nextAbort(signal));

        equal(signal.aborted, true);
        equal(reason instanceof DOMException, true);
        equal(reason.name, 'TimeoutError');
    });

    test('fires timeouts in order', async () => {
        const order = [];
        const signals = [5, 1, 10].map((delay) => {
            const signal = AbortSignal.timeout(delay);

            signal.addEventListener('abort', () => order.push(delay));

            return signal;
        });

        await withKeepAlive(() => nextAbort(signals[2]));

        assertEquals(order, [1, 5, 10]);
    });
});

describe('AbortSignal.any', () => {
    test('aborts when the first source aborts', () => {
        const first = new AbortController();
        const second = new AbortController();
        const signal = AbortSignal.any([first.signal, second.signal]);
        const reason = new Error('second');

        equal(signal.aborted, false);
        second.abort(reason);
        first.abort(new Error('first'));

        equal(signal.aborted, true);
        equal(signal.reason, reason);
    });

    test('returns an aborted signal when a source has aborted', () => {
        const reason = new Error('done');
        const signal = AbortSignal.any([new AbortController().signal, AbortSignal.abort(reason)]);

        equal(signal.aborted, true);
        equal(signal.reason, reason);
    });

    test('follows the sources of dependent signals', () => {
        const controller = new AbortController();
        const outer = AbortSignal.any([AbortSignal.any([controller.signal])]);
        const order = [];

        controller.signal.addEventListener('abort', () => order.push('source'));
        outer.addEventListener('abort', () => order.push(`outer ${outer.aborted}`));
        controller.abort();

        assertEquals(order, ['source', 'outer true']);
    });

    test('sets the reason of every dependent before abort events fire', () => {
        const controller = new AbortController();
        const first = AbortSignal.any([controller.signal]);
        const second = AbortSignal.any([controller.signal]);
        const observed = [];

        controller.signal.addEventListener('abort', () => {
            observed.push(first.aborted, second.aborted);
        });
        controller.abort();

        assertEquals(observed, [true, true]);
    });

    test('never aborts without sources', () => {
        equal(AbortSignal.any([]).aborted, false);
    });

    test('accepts iterables of signals only', () => {
        const signal = new AbortController().signal;

        equal(AbortSignal.any(new Set([signal])).aborted, false);
        assertThrows(() => AbortSignal.any(), TypeError);
        assertThrows(() => AbortSignal.any(signal), TypeError);
        assertThrows(() => AbortSignal.any([signal, {}]), TypeError);
    });

    test('combines with a timeout', async () => {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5)]);
        const reason = await withKeepAlive(() => nextAbort(signal));

        equal(reason.name, 'TimeoutError');
        equal(controller.signal.aborted, false);
    });
});
