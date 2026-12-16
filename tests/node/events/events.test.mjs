import events, {
    EventEmitter,
    EventEmitterAsyncResource,
    once,
    on,
    errorMonitor,
    getEventListeners,
    listenerCount,
} from 'node:events';
import bare from 'events';
import {
    AsyncResource,
    createHook,
    executionAsyncId,
    executionAsyncResource,
} from 'node:async_hooks';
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

test('EventEmitterAsyncResource emits in its async resource scope', () => {
    const emitter = new EventEmitterAsyncResource({ name: 'EventEmitterTask', triggerAsyncId: 7 });
    let observed;

    emitter.on('work', function (value) {
        observed = [
            this === emitter,
            value,
            emitter.asyncId,
            emitter.triggerAsyncId,
            executionAsyncId(),
            executionAsyncResource(),
        ];
    });
    emitter.emit('work', 42);

    equal(observed[0], true);
    equal(observed[1], 42);
    equal(observed[2], emitter.asyncId);
    equal(observed[3], 7);
    equal(observed[4], emitter.asyncId);
    equal(observed[5], emitter.asyncResource);
    equal(emitter.asyncResource.eventEmitter, emitter);
    assert(emitter instanceof EventEmitter);
    assert(emitter instanceof EventEmitterAsyncResource);
});

test('EventEmitterAsyncResource supports string names and subclass defaults', () => {
    class NamedEmitter extends EventEmitterAsyncResource {}

    const named = new EventEmitterAsyncResource('LegacyName');
    const subclass = new NamedEmitter();
    const initialized = [];
    const hook = createHook({
        init(_id, type) {
            if (type === 'LegacyName' || type === 'NamedEmitter') initialized.push(type);
        },
    }).enable();
    const hooked = new NamedEmitter();
    hook.disable();

    equal(named.asyncResource instanceof AsyncResource, true);
    equal(subclass.asyncResource instanceof AsyncResource, true);
    equal(hooked.asyncResource instanceof AsyncResource, true);
    equal(initialized.join(','), 'NamedEmitter');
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
