import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { assertEquals, test } from '../../harness/mod.mjs';

test('piping to process.stdout does not end it', async () => {
    const stream = new PassThrough();

    stream.pipe(process.stdout);
    const ended = once(stream, 'end');

    stream.end('Before shutdown\n');
    await ended;

    assertEquals(process.stdout.writableEnded, false);
    assertEquals(process.stdout.destroyed, false);
    assertEquals(process.stdout.writable, true);

    console.log('After shutdown');
});
