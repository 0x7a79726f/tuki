import zlib from 'node:zlib';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

const first = zlib.gzipSync('first');
const second = zlib.gzipSync('second');
const members = Buffer.concat([first, second]);

for (const name of ['gunzip', 'unzip']) {
    test(`${name} decodes every gzip member and permits zero padding`, async () => {
        equal(zlib[name + 'Sync'](members).toString(), 'firstsecond');
        equal(
            zlib[name + 'Sync'](Buffer.concat([members, Buffer.alloc(4)])).toString(),
            'firstsecond',
        );
        const result = await new Promise((resolve, reject) => {
            zlib[name](members, (error, bytes) => (error ? reject(error) : resolve(bytes)));
        });
        equal(result.toString(), 'firstsecond');
        assertThrows(() => zlib[name + 'Sync'](members, { maxOutputLength: 10 }));
        assertThrows(() => zlib[name + 'Sync'](members.subarray(0, members.length - 1)));
        assertThrows(() => zlib[name + 'Sync'](Buffer.concat([first, Buffer.from('invalid')])));
    });

    test(`${name} streams accept members split at every byte boundary`, async () => {
        const stream = zlib[name === 'gunzip' ? 'createGunzip' : 'createUnzip']();
        const chunks = [];
        stream.on('data', (chunk) => chunks.push(chunk));
        const ended = once(stream, 'end');

        for (const byte of members) stream.write(Buffer.from([byte]));
        stream.end();
        await ended;

        equal(Buffer.concat(chunks).toString(), 'firstsecond');
    });
}
