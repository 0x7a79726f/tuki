import {
    describe,
    test,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

describe('EventTarget dispatch', () => {
    test('skips listeners removed during the dispatch', () => {
        const target = new EventTarget();
        const calls = [];
        const second = () => calls.push('second');

        target.addEventListener('test', () => {
            calls.push('first');
            target.removeEventListener('test', second);
        });
        target.addEventListener('test', second);
        target.dispatchEvent(new Event('test'));

        assertEquals(calls, ['first']);
    });

    test('runs listeners added during the dispatch only in later dispatches', () => {
        const target = new EventTarget();
        const calls = [];
        const added = () => calls.push('added');

        target.addEventListener('test', () => {
            calls.push('first');
            target.addEventListener('test', added);
        });
        target.dispatchEvent(new Event('test'));
        target.dispatchEvent(new Event('test'));

        assertEquals(calls, ['first', 'first', 'added']);
    });

    test('dispatches other events from inside a listener', () => {
        const target = new EventTarget();
        const calls = [];
        let depth = 0;

        target.addEventListener('test', (event) => {
            calls.push(`enter ${depth}`);

            if (depth === 0) {
                depth++;
                target.dispatchEvent(new Event('test'));
                depth--;
            }

            calls.push(`leave ${depth} ${event.currentTarget === target}`);
        });
        target.dispatchEvent(new Event('test'));

        assertEquals(calls, ['enter 0', 'enter 1', 'leave 1 true', 'leave 0 true']);
    });

    test('lets an event be dispatched again after its dispatch finishes', () => {
        const target = new EventTarget();
        const event = new Event('test');
        let calls = 0;

        target.addEventListener('test', () => calls++);
        target.dispatchEvent(event);
        target.dispatchEvent(event);

        equal(calls, 2);
    });

    test('stops at stopImmediatePropagation', () => {
        const target = new EventTarget();
        const calls = [];

        target.addEventListener('test', (event) => {
            calls.push('first');
            event.stopImmediatePropagation();
        });
        target.addEventListener('test', () => calls.push('second'));
        target.dispatchEvent(new Event('test'));
        target.dispatchEvent(new Event('test'));

        assertEquals(calls, ['first', 'first']);
    });

    test('sets dispatch state during the dispatch and resets it afterwards', () => {
        const target = new EventTarget();
        const event = new Event('test');
        let observed;

        target.addEventListener('test', (current) => {
            observed = [
                current.eventPhase,
                current.target === target,
                current.currentTarget === target,
                current.composedPath().length,
                current.composedPath()[0] === target,
            ];
        });

        equal(event.eventPhase, Event.NONE);
        equal(event.target, null);
        target.dispatchEvent(event);

        assertEquals(observed, [Event.AT_TARGET, true, true, 1, true]);
        equal(event.eventPhase, Event.NONE);
        equal(event.currentTarget, null);
        equal(event.target, target);
        assertEquals(event.composedPath(), []);
    });

    test('marks dispatched events as untrusted', () => {
        const target = new EventTarget();
        let trusted;

        target.addEventListener('test', (event) => {
            trusted = event.isTrusted;
        });
        target.dispatchEvent(new Event('test'));

        equal(trusted, false);
    });

    test('supports subclasses', () => {
        class Emitter extends EventTarget {
            emit(type) {
                return this.dispatchEvent(new CustomEvent(type, { detail: this.name }));
            }

            name = 'emitter';
        }

        const emitter = new Emitter();
        let detail;

        emitter.addEventListener('ready', (event) => {
            detail = event.detail;
        });
        emitter.emit('ready');

        equal(detail, 'emitter');
        equal(emitter instanceof EventTarget, true);
    });

    test('checks the receiver of every method', () => {
        const { addEventListener, removeEventListener, dispatchEvent } = EventTarget.prototype;

        assertThrows(() => addEventListener.call({}, 'test', () => {}), TypeError);
        assertThrows(() => removeEventListener.call(null, 'test', () => {}), TypeError);
        assertThrows(() => dispatchEvent.call({}, new Event('test')), TypeError);
    });
});
