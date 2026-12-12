import {
    describe,
    test,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

describe('Event', () => {
    test('applies dictionary defaults and members', () => {
        const plain = new Event('plain');
        const configured = new Event('configured', {
            bubbles: 1,
            cancelable: 'yes',
            composed: {},
        });

        assertEquals(
            [plain.type, plain.bubbles, plain.cancelable, plain.composed],
            ['plain', false, false, false],
        );
        assertEquals(
            [configured.bubbles, configured.cancelable, configured.composed],
            [true, true, true],
        );
        equal(new Event(undefined).type, 'undefined');
        equal(new Event(null, null).type, 'null');
        equal(typeof plain.timeStamp, 'number');
    });

    test('requires a type and a dictionary or nothing', () => {
        assertThrows(() => new Event(), TypeError);
        assertThrows(() => new Event(Symbol('type')), TypeError);
        assertThrows(() => new Event('test', 1), TypeError);
        assertThrows(() => Event('test'), TypeError);
    });

    test('cancels only cancelable events', () => {
        const cancelable = new Event('test', { cancelable: true });
        const fixed = new Event('test');

        cancelable.preventDefault();
        fixed.preventDefault();

        equal(cancelable.defaultPrevented, true);
        equal(cancelable.returnValue, false);
        equal(fixed.defaultPrevented, false);
        equal(fixed.returnValue, true);
    });

    test('cancels through returnValue', () => {
        const event = new Event('test', { cancelable: true });

        event.returnValue = true;
        equal(event.defaultPrevented, false);

        event.returnValue = false;
        equal(event.defaultPrevented, true);

        event.returnValue = true;
        equal(event.defaultPrevented, true);
    });

    test('reports cancellation from dispatchEvent', () => {
        const target = new EventTarget();

        target.addEventListener('test', (event) => event.preventDefault());

        equal(target.dispatchEvent(new Event('test', { cancelable: true })), false);
        equal(target.dispatchEvent(new Event('test')), true);
    });

    test('sets cancelBubble only to true', () => {
        const event = new Event('test');

        event.cancelBubble = false;
        equal(event.cancelBubble, false);

        event.cancelBubble = true;
        event.cancelBubble = false;
        equal(event.cancelBubble, true);

        const other = new Event('test');

        other.stopPropagation();
        equal(other.cancelBubble, true);
    });

    test('ignores initEvent during the dispatch', () => {
        const target = new EventTarget();
        const event = new Event('test');
        let type;

        target.addEventListener('test', (current) => {
            current.initEvent('changed');
            type = current.type;
        });
        target.dispatchEvent(event);

        equal(type, 'test');
    });
});

describe('CustomEvent', () => {
    test('carries a detail value', () => {
        const detail = { id: 1 };
        const event = new CustomEvent('test', { detail, bubbles: true });

        equal(event.detail, detail);
        equal(event.bubbles, true);
        equal(new CustomEvent('test').detail, null);
        equal(event instanceof Event, true);
    });
});
