// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('compression streams reject chunks that are not BufferSource values', async () => {
    for (const Constructor of [CompressionStream, DecompressionStream]) {
        for (const chunk of ['text', 1, {}]) {
            const stream = new Constructor('gzip');
            const writer = stream.writable.getWriter();
            const reader = stream.readable.getReader();
            const results = await Promise.allSettled([writer.write(chunk), reader.read()]);

            for (const result of results) {
                equal(result.status, 'rejected');
                equal(result.reason instanceof TypeError, true);
            }
        }
    }
});
