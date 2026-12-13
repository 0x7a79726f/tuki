import fs from 'node:fs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';
test('descriptor offsets, vectors, metadata and close', () => {
    const path = fs.mkdtempSync('tuki-fd-') + '/file';
    const fd = fs.openSync(path, 'w+');
    try {
        equal(fs.writeSync(fd, 'abc'), 3);
        equal(fs.writeSync(fd, 'X', 1), 1);
        equal(fs.writeSync(fd, 'd'), 1);
        const a = Buffer.alloc(2),
            b = Buffer.alloc(2);
        equal(fs.readvSync(fd, [a, b], 0), 4);
        equal(a.toString() + b.toString(), 'aXcd');
        equal(fs.fstatSync(fd).size, 4);
        fs.ftruncateSync(fd, 2);
        fs.fsyncSync(fd);
        equal(fs.fstatSync(fd).size, 2);
    } finally {
        fs.closeSync(fd);
        fs.rmSync(path.slice(0, path.lastIndexOf('/')), { recursive: true, force: true });
    }
});
