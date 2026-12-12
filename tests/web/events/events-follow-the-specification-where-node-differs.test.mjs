// META: {"runtimes":["tuki"]}
// Node.js 24 differs from the DOM Standard in these cases. Tuki follows the standard.
import {
    describe,
    test,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

function dispatch(target, type = 'test', init = undefined) {
    return target.dispatchEvent(new Event(type, init));
}

describe('events where Node.js differs', () => {
    test('AbortSignal.timeout converts the delay with EnforceRange', () => {
        for (const value of [-1, NaN, Infinity, 2 ** 53]) {
            assertThrows(() => AbortSignal.timeout(value), TypeError);
        }

        assertThrows(() => AbortSignal.timeout(), TypeError);
        equal(AbortSignal.timeout(1.9).aborted, false);
        equal(AbortSignal.timeout('10').aborted, false);
    });

    test('rejects dispatching an event that is being dispatched', () => {
        const target = new EventTarget();
        const other = new EventTarget();
        let error;

        target.addEventListener('test', (event) => {
            try {
                other.dispatchEvent(event);
            } catch (caught) {
                error = caught;
            }
        });
        target.dispatchEvent(new Event('test'));

        equal(error instanceof DOMException, true);
        equal(error.name, 'InvalidStateError');
    });

    test('calls functions with the target and handleEvent with its object', () => {
        const target = new EventTarget();
        const receivers = [];
        const object = {
            handleEvent(event) {
                receivers.push(this === object, event.currentTarget === target);
            },
        };

        target.addEventListener('test', function () {
            receivers.push(this === target);
        });
        target.addEventListener('test', object);
        dispatch(target);

        assertEquals(receivers, [true, true, true]);
    });

    test('lets a removed listener be added again with a new signal', () => {
        const target = new EventTarget();
        const first = new AbortController();
        const second = new AbortController();
        let calls = 0;
        const listener = () => calls++;

        target.addEventListener('test', listener, { signal: first.signal });
        target.removeEventListener('test', listener);
        target.addEventListener('test', listener, { signal: second.signal });
        first.abort();
        dispatch(target);
        second.abort();
        dispatch(target);

        equal(calls, 1);
    });

    test('treats primitive options as the capture flag', () => {
        const target = new EventTarget();
        const calls = [];
        const listener = () => calls.push('called');

        target.addEventListener('test', listener, 1);
        target.removeEventListener('test', listener, 'yes');
        dispatch(target);

        assertEquals(calls, []);
    });

    test('does not run listeners for events stopped before dispatch', () => {
        const target = new EventTarget();
        const event = new Event('test');
        let calls = 0;

        target.addEventListener('test', () => calls++);
        event.stopPropagation();
        target.dispatchEvent(event);
        equal(calls, 0);

        // The dispatch reset the flag.
        target.dispatchEvent(event);
        equal(calls, 1);
    });

    test('reinitializes with initEvent', () => {
        const event = new Event('first', { cancelable: true });

        event.preventDefault();
        event.stopPropagation();
        event.initEvent('second', true);

        assertEquals(
            [event.type, event.bubbles, event.cancelable, event.defaultPrevented],
            ['second', true, false, false],
        );
        equal(event.cancelBubble, false);
        assertThrows(() => event.initEvent(), TypeError);
    });

    test('exposes the phase constants', () => {
        assertEquals(
            [Event.NONE, Event.CAPTURING_PHASE, Event.AT_TARGET, Event.BUBBLING_PHASE],
            [0, 1, 2, 3],
        );
        equal(new Event('test').AT_TARGET, 2);
    });

    test('reinitializes with initCustomEvent', () => {
        const event = new CustomEvent('first', { detail: 1 });

        event.initCustomEvent('second', true, true, 2);

        assertEquals(
            [event.type, event.bubbles, event.cancelable, event.detail],
            ['second', true, true, 2],
        );
    });

    test('runs capture listeners at the target before the others', () => {
        const target = new EventTarget();
        const calls = [];

        target.addEventListener('test', () => calls.push('bubble'));
        target.addEventListener('test', () => calls.push('capture'), { capture: true });
        dispatch(target);

        assertEquals(calls, ['capture', 'bubble']);
    });

    test('skips the non-capture listeners after stopPropagation in a capture listener', () => {
        const target = new EventTarget();
        const calls = [];

        target.addEventListener(
            'test',
            (event) => {
                calls.push('capture');
                event.stopPropagation();
            },
            true,
        );
        target.addEventListener('test', () => calls.push('capture 2'), true);
        target.addEventListener('test', () => calls.push('bubble'));
        dispatch(target);

        assertEquals(calls, ['capture', 'capture 2']);
    });

    test('defines isTrusted as an unforgeable own accessor shared by all events', () => {
        const first = Object.getOwnPropertyDescriptor(new Event('a'), 'isTrusted');
        const second = Object.getOwnPropertyDescriptor(new CustomEvent('b'), 'isTrusted');

        equal(typeof first.get, 'function');
        equal(first.get, second.get);
        equal(first.set, undefined);
        equal(first.enumerable, true);
        equal(first.configurable, false);
        equal('isTrusted' in Event.prototype, false);
    });

    test('reads listener options in dictionary order', () => {
        const target = new EventTarget();
        const reads = [];
        const options = {};

        for (const key of ['signal', 'passive', 'once', 'capture']) {
            Object.defineProperty(options, key, {
                get() {
                    reads.push(key);

                    return undefined;
                },
            });
        }

        target.addEventListener('test', () => {}, options);
        target.removeEventListener('test', () => {}, options);

        assertEquals(reads, ['capture', 'once', 'passive', 'signal', 'capture']);
    });

    test('stores objects without [[Call]] as event handlers that do nothing', () => {
        const controller = new AbortController();
        const handler = {};

        controller.signal.onabort = 'not a function';
        equal(controller.signal.onabort, null);

        controller.signal.onabort = handler;
        equal(controller.signal.onabort, handler);
        controller.abort();
        equal(controller.signal.aborted, true);
    });

    test('cancels the event when an event handler returns false', () => {
        const target = new AbortController().signal;
        const event = new Event('abort', { cancelable: true });

        target.onabort = () => false;

        equal(target.dispatchEvent(event), false);
        equal(event.defaultPrevented, true);
    });

    test('exposes interface members as enumerable accessors and methods', () => {
        for (const [prototype, name] of [
            [Event.prototype, 'type'],
            [Event.prototype, 'composedPath'],
            [EventTarget.prototype, 'addEventListener'],
            [AbortSignal.prototype, 'onabort'],
            [AbortController.prototype, 'signal'],
            [AbortSignal, 'timeout'],
        ]) {
            equal(Object.getOwnPropertyDescriptor(prototype, name).enumerable, true, name);
        }

        assertEquals(
            [Event, CustomEvent, EventTarget, AbortController, AbortSignal].map(
                (constructor) => constructor.length,
            ),
            [1, 1, 0, 0, 0],
        );
        equal(Object.prototype.toString.call(new AbortController().signal), '[object AbortSignal]');
        equal(Object.getOwnPropertyDescriptor(globalThis, 'EventTarget').enumerable, false);
    });
});
