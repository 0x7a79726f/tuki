import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { Buffer } from 'buffer';
import { readFileSync, writeFileSync, readFile, writeFile } from 'fs';
import { readFile as read, writeFile as write } from 'fs/promises';

const path = process.cwd() + '/binary.bin';
const bytes = new Uint8Array([99, 0, 255, 128, 65, 99]);

writeFileSync(path, new DataView(bytes.buffer, 1, 4));

let result = readFileSync(path);

assert(Buffer.isBuffer(result));
equal(result.toString('hex'), '00ff8041');
equal(readFileSync(path, 'hex'), '00ff8041');
assert(Buffer.isBuffer(readFileSync(path, { encoding: null })));

const source = Buffer.from([0, 255, 1]);
const pending = write(path, source);

source.fill(99);

await pending;

result = await read(path);

assert(Buffer.isBuffer(result));
equal(result.toString('hex'), '00ff01');

await new Promise((resolve, reject) =>
    readFile(path, (error, bytes) => {
        if (error) return reject(error);

        assert(Buffer.isBuffer(bytes));
        equal(bytes.toString('hex'), '00ff01');
        resolve();
    }),
);

await new Promise((resolve, reject) =>
    writeFile(path, '💩', 'utf16le', (error) => (error ? reject(error) : resolve())),
);

equal(await read(path, 'utf16le'), '💩');

await Promise.all(Array.from({ length: 8 }, () => read(path)));

for (const options of ['bogus', { encoding: 'base32' }, 1]) {
    let rejected = false;

    try {
        await read(path, options);
    } catch {
        rejected = true;
    }

    assert(rejected);
}
Buffer.from = () => {
    throw new Error('public mutation');
};
Buffer.prototype.toString = () => {
    throw new Error('public mutation');
};
writeFileSync(path, 'safe');

equal(readFileSync(path, 'utf8'), 'safe');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
