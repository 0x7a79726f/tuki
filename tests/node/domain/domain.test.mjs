// META: {"runtimes":["tuki"]}
import domain from 'node:domain';
import { EventEmitter } from 'node:events';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('domain scopes propagate through asynchronous callbacks', async () => {
    const d = domain.create();
    equal(domain.active, null);
    const result = await d.run(async () => {
        equal(domain.active, d);
        await Promise.resolve();
        equal(process.domain, d);
        return 42;
    });
    equal(result, 42);
    equal(domain.active, null);
});

test('domain catches emitter errors and supports intercept', async () => {
    const d = domain.create();
    const emitter = new EventEmitter();
    d.add(emitter);
    const error = new Error('marker');
    const errors = [];
    d.on('error', (value) => errors.push(value));
    emitter.emit('error', error);
    equal(errors[0], error);
    equal(error.domainEmitter, emitter);
    const fn = d.intercept((value) => value * 2);
    equal(fn(null, 4), 8);
    fn(error);
    equal(errors[1], error);
    d.remove(emitter);
    equal(emitter.domain, null);
});

test('domain routes asynchronous timer errors', async () => {
    const d = domain.create();
    const caught = new Promise((resolve) => d.once('error', resolve));
    d.run(() =>
        setTimeout(() => {
            throw new Error('timer');
        }, 1),
    );
    equal((await caught).message, 'timer');
});
