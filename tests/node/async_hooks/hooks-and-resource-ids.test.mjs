import {
    AsyncResource,
    asyncWrapProviders,
    createHook,
    executionAsyncId,
    executionAsyncResource,
    triggerAsyncId,
} from 'node:async_hooks';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

function nextTick() {
    return new Promise((resolve) => process.nextTick(resolve));
}

test('asyncWrapProviders is a frozen null-prototype table', () => {
    equal(Object.getPrototypeOf(asyncWrapProviders), null);
    assert(Object.isFrozen(asyncWrapProviders));
    equal(asyncWrapProviders.NONE, 0);
    equal(asyncWrapProviders.PROMISE, 27);
});

test('AsyncResource scopes report the resource IDs and restore the outer ones', () => {
    const outer = [executionAsyncId(), triggerAsyncId(), executionAsyncResource()];
    const resource = new AsyncResource('Example', { triggerAsyncId: 7 });

    const inside = resource.runInAsyncScope(() => [
        executionAsyncId(),
        triggerAsyncId(),
        executionAsyncResource(),
    ]);

    equal(inside[0], resource.asyncId());
    equal(inside[1], 7);
    equal(inside[2], resource);
    equal(resource.triggerAsyncId(), 7);
    equal(executionAsyncId(), outer[0]);
    equal(triggerAsyncId(), outer[1]);
    equal(executionAsyncResource(), outer[2]);
});

test('enabled hooks see AsyncResource init, before, after and destroy', async () => {
    const events = [];
    const hook = createHook({
        init(asyncId, type, trigger, resource) {
            if (type === 'HookedResource') {
                events.push(['init', trigger, resource instanceof AsyncResource]);
            }
        },
        before(asyncId) {
            if (asyncId === resourceId) events.push(['before']);
        },
        after(asyncId) {
            if (asyncId === resourceId) events.push(['after']);
        },
        destroy(asyncId) {
            if (asyncId === resourceId) events.push(['destroy']);
        },
    });
    let resourceId;

    equal(hook.enable(), hook);

    const resource = new AsyncResource('HookedResource', { triggerAsyncId: 3 });
    resourceId = resource.asyncId();
    resource.runInAsyncScope(() => events.push(['run']));
    resource.emitDestroy();
    equal(events.at(-1)[0], 'after');

    await nextTick();
    await new Promise((resolve) => setImmediate(resolve));
    equal(hook.disable(), hook);

    equal(
        JSON.stringify(events),
        JSON.stringify([['init', 3, true], ['before'], ['run'], ['after'], ['destroy']]),
    );
});

test('a disabled hook receives no events', () => {
    let calls = 0;
    createHook({ init: () => calls++ })
        .enable()
        .disable();

    new AsyncResource('Ignored');

    equal(calls, 0);
});

test('bound functions run in the resource scope', () => {
    const resource = new AsyncResource('Bound');
    const bound = resource.bind(function (value) {
        return [this, value, executionAsyncId()];
    }, 'receiver');

    const [receiver, value, asyncId] = bound(5);

    equal(receiver, 'receiver');
    equal(value, 5);
    equal(asyncId, resource.asyncId());
});

test('assigning bound function asyncResource does not change execution', () => {
    const resource = new AsyncResource('r');
    const bound = resource.bind(() => executionAsyncResource() === resource);

    equal(bound.asyncResource, resource);
    bound.asyncResource = 42;
    equal(bound.asyncResource, 42);
    equal(bound(), true);
});

test('createHook and AsyncResource validate like Node', () => {
    assertThrows(() => createHook({ init: 5 }), {
        code: 'ERR_ASYNC_CALLBACK',
        name: 'TypeError',
        message: 'hook.init must be a function',
    });
    assertThrows(() => new AsyncResource('T', { triggerAsyncId: -2 }), {
        code: 'ERR_INVALID_ASYNC_ID',
        message: 'Invalid triggerAsyncId value: -2',
    });
    assertThrows(() => new AsyncResource('T', { triggerAsyncId: 'x' }), {
        code: 'ERR_INVALID_ASYNC_ID',
    });

    equal(new AsyncResource('T', 9).triggerAsyncId(), 9);
});
