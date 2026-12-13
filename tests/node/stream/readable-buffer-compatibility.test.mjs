import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { Readable } from 'node:stream';
import { Buffer } from 'node:buffer';

function bufferedChunks(stream) {
    const state = stream._readableState;
    // Node 24 uses an array with a cursor; older Node uses an iterable list.
    return state.bufferIndex ? state.buffer.slice(state.bufferIndex) : Array.from(state.buffer);
}

test('readable state exposes only unread chunks', () => {
    const stream = new Readable({ read() {} });
    stream.push(Buffer.from('abc'));
    stream.push(Buffer.from('def'));
    equal(Buffer.concat(bufferedChunks(stream)).toString(), 'abcdef');
    equal(stream.read(2).toString(), 'ab');
    equal(Buffer.concat(bufferedChunks(stream)).toString(), 'cdef');
    stream.setEncoding('utf8');
    equal(bufferedChunks(stream).join(''), 'cdef');
    equal(stream.read(), 'cdef');
    equal(bufferedChunks(stream).length, 0);
    stream.destroy();
});

test('response-body consumers can collect buffered and subsequent pushes exactly once', async () => {
    let consuming = false;
    const chunks = [];
    class Body extends Readable {
        push(chunk) {
            if (consuming && chunk !== null) {
                chunks.push(chunk);
                return true;
            }
            return super.push(chunk);
        }
    }
    const stream = new Body({ read() {} });
    stream.push(Buffer.from('{"answer":'));
    consuming = true;
    chunks.push(...bufferedChunks(stream));
    const finished = new Promise((resolve, reject) => {
        stream.on('error', reject);
        stream.on('end', resolve);
    });
    stream.resume();
    while (stream.read() !== null) {}
    stream.push(Buffer.from('42}'));
    stream.push(null);
    await finished;
    const result = Buffer.concat(chunks);
    equal(JSON.parse(result.utf8Slice(0, result.length)).answer, 42);
});

test('readable state reports destruction, close and error', async () => {
    const stream = new Readable({ read() {} });
    const error = new Error('aborted');
    const state = stream._readableState;
    equal(state.destroyed, false);
    equal(state.closeEmitted, false);
    const finished = new Promise((resolve) => stream.on('close', resolve));
    stream.on('error', () => {});
    stream.destroy(error);
    equal(state.destroyed, true);
    equal(state.errored, error);
    await finished;
    equal(state.closeEmitted, true);
});
