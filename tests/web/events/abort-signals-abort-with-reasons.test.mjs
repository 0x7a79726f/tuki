import {
    describe,
    test,
    assertEquals,
    assertRejects,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

function assertAbortError(reason) {
    equal(reason instanceof DOMException, true);
    equal(reason.name, 'AbortError');
}

describe('AbortController', () => {
    test('starts with a signal that has not aborted', () => {
        const controller = new AbortController();

        equal(controller.signal, controller.signal);
        equal(controller.signal.aborted, false);
        equal(controller.signal.reason, undefined);
        equal(controller.signal.onabort, null);
        controller.signal.throwIfAborted();
    });

    test('aborts with an AbortError when no reason is given', () => {
        const controller = new AbortController();

        controller.abort();

        equal(controller.signal.aborted, true);
        assertAbortError(controller.signal.reason);
    });

    test('keeps the first reason and fires abort once', () => {
        const controller = new AbortController();
        const reason = new Error('first');
        const events = [];

        controller.signal.addEventListener('abort', (event) => {
            events.push([event.type, event.isTrusted, event.target === controller.signal]);
        });
        controller.abort(reason);
        controller.abort(new Error('second'));

        equal(controller.signal.reason, reason);
        assertEquals(events, [['abort', true, true]]);
    });

    test('accepts any reason', () => {
        for (const reason of [null, 0, '', false, Symbol('reason')]) {
            const controller = new AbortController();

            controller.abort(reason);

            equal(controller.signal.reason, reason);
        }
    });

    test('runs onabort with the signal as its receiver', () => {
        const controller = new AbortController();
        const calls = [];

        controller.signal.onabort = function (event) {
            calls.push(this === controller.signal, event.type);
        };
        controller.abort();

        assertEquals(calls, [true, 'abort']);
    });

    test('replaces and removes onabort', () => {
        const controller = new AbortController();
        const calls = [];
        const handler = () => calls.push('handler');

        controller.signal.onabort = () => calls.push('replaced');
        controller.signal.onabort = handler;
        equal(controller.signal.onabort, handler);

        controller.signal.onabort = null;
        equal(controller.signal.onabort, null);

        controller.signal.onabort = handler;
        controller.abort();

        assertEquals(calls, ['handler']);
    });
});

describe('AbortSignal', () => {
    test('cannot be constructed directly', () => {
        assertThrows(() => new AbortSignal(), TypeError);
    });

    test('abort() returns an aborted signal', () => {
        const signal = AbortSignal.abort();
        const reason = { custom: true };

        equal(signal.aborted, true);
        assertAbortError(signal.reason);
        equal(AbortSignal.abort(reason).reason, reason);
        assertAbortError(AbortSignal.abort(undefined).reason);
    });

    test('throwIfAborted throws the reason', () => {
        const reason = new Error('stop');
        const signal = AbortSignal.abort(reason);

        equal(
            assertThrows(() => signal.throwIfAborted()),
            reason,
        );
        equal(
            assertThrows(() => AbortSignal.abort('text').throwIfAborted()),
            'text',
        );
    });

    test('can reject a pending operation', async () => {
        const controller = new AbortController();
        const operation = new Promise((resolve, reject) => {
            controller.signal.addEventListener('abort', () => reject(controller.signal.reason));
        });

        controller.abort(new RangeError('cancelled'));

        await assertRejects(operation, RangeError);
    });

    test('checks the receiver of its members', () => {
        const aborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted').get;
        const { throwIfAborted } = AbortSignal.prototype;
        const { abort } = AbortController.prototype;

        assertThrows(() => aborted.call(new EventTarget()), TypeError);
        assertThrows(() => throwIfAborted.call({}), TypeError);
        assertThrows(() => abort.call(AbortSignal.abort()), TypeError);
    });
});
