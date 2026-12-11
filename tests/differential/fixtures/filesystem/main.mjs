import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync, readFile, writeFile } from 'node:fs';
import { readFile as read, writeFile as write } from 'node:fs/promises';

const filename = process.cwd() + '/binary.bin';

function snapshot(value) {
    return Buffer.isBuffer(value) ? { buffer: [...value] } : value;
}

function readWithCallback(path, options) {
    return new Promise((resolve, reject) => {
        readFile(path, options, (error, data) => {
            if (error) {
                reject(error);

                return;
            }

            resolve(data);
        });
    });
}

function writeWithCallback(path, text, encoding) {
    return new Promise((resolve, reject) => {
        writeFile(path, text, encoding, (error) => {
            if (error) {
                reject(error);

                return;
            }

            resolve();
        });
    });
}

async function record(name, operation) {
    let result;

    try {
        result = { value: snapshot(await operation()) };
    } catch (error) {
        result = { error: error.name };
    }

    console.log(JSON.stringify({ name, result }));
}

const bytes = new Uint8Array([99, 0, 128, 255, 65, 99]);

writeFileSync(filename, new DataView(bytes.buffer, 1, 4));

for (const options of [
    undefined,
    null,
    '',
    'hex',
    'base64',
    'utf8',
    'latin1',
    { encoding: null },
    { encoding: 'ascii' },
    'invalid',
    { encoding: 'invalid' },
    1,
]) {
    const label = JSON.stringify(options);

    await record(`sync-read:${label}`, () => readFileSync(filename, options));

    await record(`promise-read:${label}`, () => read(filename, options));

    await record(`callback-read:${label}`, () => readWithCallback(filename, options));
}

for (const encoding of ['utf8', 'utf16le', 'latin1', 'ascii', 'base64', 'hex']) {
    for (const text of ['💩', '\ud800', 'cafe', 'YQ==', '00ff80']) {
        await record(`sync-write:${encoding}:${text}`, () => {
            writeFileSync(filename, text, encoding);

            return readFileSync(filename);
        });

        await record(`promise-write:${encoding}:${text}`, async () => {
            await write(filename, text, { encoding });

            return read(filename);
        });

        await record(`callback-write:${encoding}:${text}`, async () => {
            await writeWithCallback(filename, text, encoding);

            return read(filename);
        });
    }
}

for (const view of [
    bytes.subarray(1, 5),
    new DataView(bytes.buffer, 2, 2),
    new Uint16Array(bytes.buffer, 2, 2),
]) {
    await record(`view:${view.constructor.name}`, async () => {
        await write(filename, view);

        return read(filename);
    });
}

// Keep source memory stable until completion, as required by Node's async I/O contract.
// Tuki's mandatory owned snapshot is tested separately in the embedding suite.
await record('write-source-lifetime', async () => {
    const source = Buffer.from([0, 255, 1]);

    await write(filename, source);

    source.fill(99);

    return read(filename);
});

for (const data of [undefined, null, 123, {}, new ArrayBuffer(2)]) {
    await record(`invalid-data:${String(data)}`, () => write(filename, data));
}
