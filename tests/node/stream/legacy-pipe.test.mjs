import { Duplex, PassThrough, Stream, Writable } from 'node:stream';
import { once } from 'node:events';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('legacy Stream subclasses pipe through data and end events', async () => {
    const source = new Stream();
    const destination = new PassThrough();
    let received = '';
    let piped;

    destination.on('pipe', (stream) => {
        piped = stream;
    });
    destination.on('data', (chunk) => {
        received += chunk;
    });

    equal(source.pipe(destination), destination);
    equal(piped, source);

    source.emit('data', 'hello ');
    source.emit('data', 'world');
    source.emit('end');
    await once(destination, 'finish');

    equal(received, 'hello world');
    equal(source.listenerCount('data'), 0);
});

test('legacy pipe honors end: false', () => {
    const source = new Stream();
    const destination = new PassThrough();

    source.pipe(destination, { end: false });
    source.emit('end');

    equal(destination.writableEnded, false);
});

test('piping from a Writable reports ERR_STREAM_CANNOT_PIPE', async () => {
    const writable = new Writable({
        write(_chunk, _encoding, callback) {
            callback();
        },
    });

    equal(writable.pipe(new PassThrough()), undefined);

    const [error] = await once(writable, 'error');
    equal(error.code, 'ERR_STREAM_CANNOT_PIPE');
    equal(error.message, 'Cannot pipe, not readable');
    assert(writable.destroyed);
});

test('Duplex keeps the Readable pipe', () => {
    equal(Duplex.prototype.pipe, PassThrough.prototype.pipe);
    assert(Duplex.prototype.pipe !== Writable.prototype.pipe);
    assert(Stream.prototype.pipe !== Duplex.prototype.pipe);
});
