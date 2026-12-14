import dc from 'node:diagnostics_channel';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import {
    test,
    assertStrictEquals as equal,
    assertEquals,
    assertThrows,
    assertRejects,
} from '../../harness/mod.mjs';

test('channel identity, duplicate subscriptions and reentrant mutations', () => {
    equal(createRequire(import.meta.url)('diagnostics_channel'), dc);
    const name = Symbol('diagnostic');
    const ch = dc.channel(name);
    equal(ch, dc.channel(name));
    equal(ch instanceof dc.Channel, true);
    equal(ch.hasSubscribers, false);
    const calls = [];
    const second = (message, channelName) => {
        equal(channelName, name);
        calls.push(message);
    };
    const first = () => {
        ch.unsubscribe(second);
    };
    dc.subscribe(name, first);
    ch.subscribe(second);
    ch.subscribe(second);
    equal(dc.hasSubscribers(name), true);
    ch.publish('first');
    ch.publish('second');
    assertEquals(calls, ['first', 'first', 'second']);
    equal(ch.unsubscribe(first), true);
    equal(ch.unsubscribe(second), false);
    equal(ch.hasSubscribers, false);
    assertThrows(() => dc.channel(123), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('bound stores propagate through promises and restore their parent scope', async () => {
    const ch = dc.channel(Symbol('store'));
    const storage = new AsyncLocalStorage();
    const observed = [];
    const subscriber = () => observed.push(storage.getStore());
    ch.bindStore(storage, (message) => message.id);
    ch.subscribe(subscriber);
    const receiver = {};
    const result = await storage.run('outer', async () => {
        const pending = ch.runStores(
            { id: 'inner' },
            async function (value) {
                equal(this, receiver);
                equal(storage.getStore(), 'inner');
                await Promise.resolve();
                equal(storage.getStore(), 'inner');
                return value;
            },
            receiver,
            42,
        );
        equal(storage.getStore(), 'outer');
        return pending;
    });
    equal(result, 42);
    assertEquals(observed, ['inner']);
    equal(ch.unsubscribe(subscriber), true);
    equal(ch.hasSubscribers, true);
    equal(ch.unbindStore(storage), true);
    equal(ch.hasSubscribers, false);
});

test('tracing channels report sync and promise lifecycle with a shared context', async () => {
    const trace = dc.tracingChannel('test-trace');
    const events = [];
    const handlers = {};
    for (const phase of ['start', 'end', 'asyncStart', 'asyncEnd', 'error']) {
        handlers[phase] = (context) => events.push([phase, context.result, context.error]);
    }
    trace.subscribe(handlers);
    const context = {};
    equal(
        trace.traceSync((a) => a + 1, context, null, 2),
        3,
    );
    equal(context.result, 3);
    assertEquals(events, [
        ['start', undefined, undefined],
        ['end', 3, undefined],
    ]);
    events.length = 0;
    equal(await trace.tracePromise(async () => 42, {}), 42);
    assertEquals(events, [
        ['start', undefined, undefined],
        ['end', undefined, undefined],
        ['asyncStart', 42, undefined],
        ['asyncEnd', 42, undefined],
    ]);
    events.length = 0;
    const failure = new Error('marker');
    await assertRejects(
        () =>
            trace.tracePromise(async () => {
                throw failure;
            }, {}),
        { message: 'marker' },
    );
    assertEquals(
        events.map((event) => event[0]),
        ['start', 'end', 'error', 'asyncStart', 'asyncEnd'],
    );
    equal(events[2][2], failure);
    equal(trace.unsubscribe(handlers), true);
    equal(trace.hasSubscribers, false);
});

test('callback tracing preserves receiver, arguments, result and bound stores', async () => {
    const trace = dc.tracingChannel('test-callback');
    const storage = new AsyncLocalStorage();
    const phases = [];
    const handlers = {
        start: () => phases.push('start'),
        end: () => phases.push('end'),
        asyncStart: () => phases.push('asyncStart'),
        asyncEnd: () => phases.push('asyncEnd'),
    };
    trace.subscribe(handlers);
    trace.asyncStart.bindStore(storage, (context) => context.result);
    const receiver = {};
    let callback;
    const context = {};
    equal(
        trace.traceCallback(
            (cb) => {
                callback = cb;
                return 9;
            },
            0,
            context,
            null,
            function (error, value, extra) {
                equal(this, receiver);
                equal(error, null);
                equal(value, 5);
                equal(extra, 7);
                equal(storage.getStore(), 5);
                return 11;
            },
        ),
        9,
    );
    equal(callback.call(receiver, null, 5, 7), undefined);
    equal(context.result, 5);
    assertEquals(phases, ['start', 'end', 'asyncStart', 'asyncEnd']);
    trace.asyncStart.unbindStore(storage);
    trace.unsubscribe(handlers);
});
