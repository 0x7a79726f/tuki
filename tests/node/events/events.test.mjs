import events, {
    EventEmitter,
    once,
    on,
    errorMonitor,
    getEventListeners,
    listenerCount,
} from 'node:events';
import bare from 'events';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('identity, inheritance, listener ordering and mutation during dispatch', () => {
    equal(events, bare);
    equal(events, EventEmitter);
    const emitter = new EventEmitter();
    const calls = [];
    const second = () => calls.push('second');
    emitter.on('x', () => {
        calls.push('first');
        emitter.off('x', second);
    });
    emitter.on('x', second);
    emitter.prependOnceListener('x', () => calls.push('once'));
    equal(emitter.emit('x'), true);
    equal(emitter.emit('x'), true);
    equal(calls.join(','), 'once,first,second,first');
    equal(emitter.listenerCount('x'), 1);
    equal(emitter.emit('missing'), false);
    emitter.removeAllListeners();
    equal(emitter.eventNames().length, 0);
});

test('once exposes original listeners and removes before recursive emit', () => {
    const emitter = new EventEmitter();
    let count = 0;
    const listener = () => {
        count++;
        emitter.emit('x');
    };
    emitter.once('x', listener);
    equal(emitter.listeners('x')[0], listener);
    equal(emitter.rawListeners('x')[0].listener, listener);
    emitter.emit('x');
    equal(count, 1);
});

test('unhandled error and error monitor', () => {
    const emitter = new EventEmitter();
    const error = new Error('marker');
    let observed;
    emitter.on(errorMonitor, (value) => {
        observed = value;
    });
    assertThrows(() => emitter.emit('error', error), Error);
    equal(observed, error);
    emitter.on('error', (value) => equal(value, error));
    equal(emitter.emit('error', error), true);
});

test('once and on consume events without leaking listeners', async () => {
    const emitter = new EventEmitter();
    const pending = once(emitter, 'x');
    emitter.emit('x', 42);
    equal((await pending)[0], 42);
    equal(emitter.listenerCount('error'), 0);
    const iterator = on(emitter, 'x');
    emitter.emit('x', 1);
    equal((await iterator.next()).value[0], 1);
    await iterator.return();
    equal(emitter.listenerCount('x'), 0);
    assert((await iterator.next()).done);
});

test('listenerCount and getEventListeners accept EventTargets', () => {
    const target = new EventTarget();
    const first = () => {};
    const second = { handleEvent() {} };

    target.addEventListener('ping', first);
    target.addEventListener('ping', second);

    equal(listenerCount(target, 'ping'), 2);
    equal(listenerCount(target, 'other'), 0);

    const listeners = getEventListeners(target, 'ping');

    equal(listeners.length, 2);
    equal(listeners[0], first);
    equal(listeners[1], second);

    target.removeEventListener('ping', first);
    equal(listenerCount(target, 'ping'), 1);

    const emitter = new EventEmitter();

    emitter.on('ping', first);
    equal(listenerCount(emitter, 'ping'), 1);
    equal(getEventListeners(emitter, 'ping')[0], first);

    assertThrows(() => listenerCount({}, 'ping'), { code: 'ERR_INVALID_ARG_TYPE' });
    assertThrows(() => getEventListeners({}, 'ping'), { code: 'ERR_INVALID_ARG_TYPE' });
});
