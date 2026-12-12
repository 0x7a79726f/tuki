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

describe('EventTarget listener identity', () => {
    test('adds a type, callback, and capture combination once', () => {
        const target = new EventTarget();
        const calls = [];
        const listener = (event) => calls.push(event.type);

        target.addEventListener('test', listener);
        target.addEventListener('test', listener);
        target.addEventListener('test', listener, { once: true });
        target.addEventListener('other', listener);
        dispatch(target);

        assertEquals(calls, ['test']);
    });

    test('treats capture and non-capture registrations as different listeners', () => {
        const target = new EventTarget();
        let calls = 0;
        const listener = () => calls++;

        target.addEventListener('test', listener);
        target.addEventListener('test', listener, true);
        dispatch(target);
        equal(calls, 2);

        target.removeEventListener('test', listener, { capture: true });
        dispatch(target);
        equal(calls, 3);

        target.removeEventListener('test', listener, false);
        dispatch(target);
        equal(calls, 3);
    });

    test('reads handleEvent when the listener is invoked', () => {
        const target = new EventTarget();
        const calls = [];
        const object = {};

        target.addEventListener('test', object);
        object.handleEvent = () => calls.push('first');
        dispatch(target);
        object.handleEvent = () => calls.push('second');
        dispatch(target);

        assertEquals(calls, ['first', 'second']);
    });

    test('ignores null callbacks and rejects callbacks that are not objects', () => {
        const target = new EventTarget();

        target.addEventListener('test', null);
        target.addEventListener('test', undefined);
        target.removeEventListener('test', null);
        equal(dispatch(target), true);

        assertThrows(() => target.addEventListener('test', 'listener'), TypeError);
        assertThrows(() => target.removeEventListener('test', 1), TypeError);
        assertThrows(() => target.addEventListener('test'), TypeError);
        assertThrows(() => target.dispatchEvent({ type: 'test' }), TypeError);
    });

    test('converts the type and keeps targets independent', () => {
        const first = new EventTarget();
        const second = new EventTarget();
        const calls = [];

        first.addEventListener(42, () => calls.push('first'));
        second.addEventListener('42', () => calls.push('second'));
        dispatch(first, '42');

        assertEquals(calls, ['first']);
        assertThrows(() => first.addEventListener(Symbol('type'), () => {}), TypeError);
    });
});

describe('EventTarget listener options', () => {
    test('removes once listeners before calling them', () => {
        const target = new EventTarget();
        let calls = 0;

        target.addEventListener(
            'test',
            () => {
                calls++;
                dispatch(target);
            },
            { once: true },
        );
        dispatch(target);
        dispatch(target);

        equal(calls, 1);
    });

    test('ignores preventDefault in passive listeners', () => {
        const target = new EventTarget();
        const observed = [];

        target.addEventListener(
            'test',
            (event) => {
                event.preventDefault();
                observed.push(event.defaultPrevented);
            },
            { passive: true },
        );
        target.addEventListener('test', (event) => {
            observed.push(event.defaultPrevented);
            event.preventDefault();
            observed.push(event.defaultPrevented);
        });

        equal(dispatch(target, 'test', { cancelable: true }), false);
        assertEquals(observed, [false, false, true]);
    });

    test('removes listeners when their signal aborts', () => {
        const target = new EventTarget();
        const controller = new AbortController();
        let calls = 0;

        target.addEventListener('test', () => calls++, { signal: controller.signal });
        dispatch(target);
        controller.abort();
        dispatch(target);

        equal(calls, 1);
    });

    test('does not add listeners with an aborted signal', () => {
        const target = new EventTarget();
        let calls = 0;

        target.addEventListener('test', () => calls++, { signal: AbortSignal.abort() });
        dispatch(target);

        equal(calls, 0);
    });

    test('rejects a signal that is not an AbortSignal', () => {
        const target = new EventTarget();

        assertThrows(() => target.addEventListener('test', () => {}, { signal: null }), TypeError);
        assertThrows(() => target.addEventListener('test', () => {}, { signal: {} }), TypeError);
    });
});
