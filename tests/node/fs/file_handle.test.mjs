import fs from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
test('file handle methods and closing', async () => {
    const dir = fs.mkdtempSync('tuki-handle-');
    const handle = await open(dir + '/file', 'w+');
    try {
        equal((await handle.write('hello')).bytesWritten, 5);
        const buffer = Buffer.alloc(5);
        equal((await handle.read(buffer, 0, 5, 0)).bytesRead, 5);
        equal(buffer.toString(), 'hello');
        equal((await handle.stat()).size, 5);
        await handle.truncate(3);
        await handle.sync();
        equal((await handle.stat()).size, 3);
    } finally {
        await handle.close();
        equal(handle.fd, -1);
        equal(await readFile(dir + '/file', 'utf8'), 'hel');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
