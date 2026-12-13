// META: {"runtimes":["tuki"]}
import fs, { createReadStream, createWriteStream } from 'node:fs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('closing before construction releases descriptors when close events are disabled', async () => {
    const dir = fs.mkdtempSync('tuki-stream-close-');
    try {
        const input = dir + '/input';
        fs.writeFileSync(input, 'data');
        const reader = createReadStream(input, { emitClose: false });
        await new Promise((resolve) => reader.close(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        equal(reader.closed, true);
        equal(reader.fd, null);

        const writer = createWriteStream(dir + '/output', { emitClose: false });
        await new Promise((resolve) => writer.close(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        equal(writer.closed, true);
        equal(writer.fd, null);
        equal(fs.existsSync(dir + '/output'), true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
