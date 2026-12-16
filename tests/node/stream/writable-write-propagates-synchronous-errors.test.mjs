import { Writable } from 'node:stream';
import { test, assertThrows } from '../../harness/mod.mjs';

test('a synchronous throw from _write reaches the write() caller', () => {
    const stream = new Writable({
        write() {
            throw new Error('write failed');
        },
    });

    assertThrows(() => stream.write('chunk'), { message: 'write failed' });
});
