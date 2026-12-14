import { Writable } from 'node:stream';
import { once } from 'node:events';
import { test, assertEquals as equal } from '../../harness/mod.mjs';

test('synchronous writes finalize before their deferred callbacks', async () => {
    const events = [];
    const stream = new Writable({
        write(chunk, encoding, callback) {
            events.push('write');
            callback();
        },
        final(callback) {
            events.push('final');
            callback();
        },
    });
    stream.on('prefinish', () => events.push('prefinish'));
    stream.on('finish', () => events.push('finish'));
    const finished = once(stream, 'finish');

    stream.write('data', () => events.push('write callback'));
    stream.end(() => events.push('end callback'));
    events.push('returned');
    await finished;

    equal(events, [
        'write',
        'final',
        'prefinish',
        'returned',
        'write callback',
        'end callback',
        'finish',
    ]);
});

test('asynchronous final callbacks emit prefinish before deferring finish', async () => {
    const events = [];
    const stream = new Writable({
        final(callback) {
            setTimeout(() => {
                events.push('before callback');
                callback();
                events.push('after callback');
            }, 0);
        },
    });
    stream.on('prefinish', () => events.push('prefinish'));
    stream.on('finish', () => events.push('finish'));
    const finished = once(stream, 'finish');

    stream.end();
    await finished;

    equal(events, ['before callback', 'prefinish', 'after callback', 'finish']);
});

test('asynchronous writes call their user callback before finalizing', async () => {
    const events = [];
    const stream = new Writable({
        write(chunk, encoding, callback) {
            setTimeout(callback, 0);
        },
        final(callback) {
            events.push('final');
            callback();
        },
    });
    const finished = once(stream, 'finish');

    stream.write('data', () => events.push('write callback'));
    stream.end();
    await finished;

    equal(events, ['write callback', 'final']);
});

test('failed synchronous writes never invoke final', async () => {
    const events = [];
    const failure = new Error('write failed');
    const stream = new Writable({
        write(chunk, encoding, callback) {
            callback(failure);
        },
        final(callback) {
            events.push('final');
            callback();
        },
    });
    stream.on('error', (error) => events.push(error));
    const closed = new Promise((resolve) => stream.once('close', resolve));

    stream.end('data');
    await closed;

    equal(events, [failure]);
});
