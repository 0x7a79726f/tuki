// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { Buffer, isAscii, isUtf8 } from 'node:buffer';

test('buffer construction sharing and binary encodings', async () => {
    equal((await import('buffer')).Buffer, Buffer);

    const source = new Uint8Array([0, 1, 2, 255]);
    const shared = Buffer.from(source.buffer, 1, 2);

    shared[0] = 42;

    equal(source[1], 42);

    const slice = shared.slice(0, 1);

    slice[0] = 43;

    equal(source[1], 43);

    const copy = Buffer.from(shared);

    copy[0] = 99;

    equal(source[1], 43);
    assert(shared instanceof Uint8Array);
    assert(Buffer.isBuffer(shared));
    assert(Buffer.isBuffer(shared.subarray(0)));
    assert(Buffer.isBuffer(shared.map((x) => x)));
    equal([...Buffer.from(new Uint16Array([257, 511]))].join(','), '1,255');
    equal(Buffer.from(new DataView(source.buffer)).length, 0);
    equal([...Buffer.copyBytesFrom(new Uint16Array([257, 511]))].join(','), '1,1,255,1');
    equal(Buffer.from('\ud800', 'utf16le').toString('hex'), '00d8');
    equal(Buffer.from([0, 0xd8]).toString('utf16le'), '\ud800');
    equal(Buffer.from('\ud800').toString('hex'), 'efbfbd');
    equal(Buffer.from('💩', 'latin1').toString('hex'), '3da9');
    equal(Buffer.from('ab!cd', 'base64').toString('hex'), '69b71d');
    equal(Buffer.from('YQ====', 'base64url').toString(), 'a');
    equal(Buffer.from('12ffz1', 'hex').toString('hex'), '12ff');
    assert(isUtf8(Buffer.from('💩')));
    assert(!isUtf8(new Uint8Array([255])));
    assert(isAscii(Buffer.from('test')));
    assert(!isAscii(Buffer.from('é')));
});
