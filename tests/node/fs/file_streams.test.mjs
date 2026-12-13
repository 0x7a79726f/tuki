import fs, { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { text } from 'node:stream/consumers';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
test('file streams, byte ranges, and pipeline', async () => {
    const dir = fs.mkdtempSync('tuki-stream-');
    try {
        fs.writeFileSync(dir + '/input', 'abcdef');
        await pipeline(
            createReadStream(dir + '/input', { start: 1, end: 3, highWaterMark: 1 }),
            createWriteStream(dir + '/output', { highWaterMark: 1, flush: true }),
        );
        equal(fs.readFileSync(dir + '/output', 'utf8'), 'bcd');
        const file = await fs.promises.open(dir + '/input', 'r');
        try {
            equal(await text(file.createReadStream({ start: 2, autoClose: false })), 'cdef');
            equal((await file.stat()).size, 6);
        } finally {
            await file.close();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
