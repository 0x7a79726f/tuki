import decoder, { StringDecoder } from 'node:string_decoder';
import bare from 'string_decoder';
import { Buffer } from 'node:buffer';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('UTF-8 split sequences and incomplete input', () => {
    equal(decoder, bare);
    const d = new StringDecoder('UTF-8');
    equal(d.encoding, 'utf8');
    equal(d.write(Buffer.from([0xf0, 0x9f])), '');
    equal(d.lastNeed, 2);
    equal(d.lastTotal, 4);
    equal(d.write(new Uint8Array([0x98, 0x80])), '😀');
    equal(d.lastNeed, 0);
    equal(d.write(new Uint8Array([0xe2])), '');
    equal(d.end(), '\ufffd');
    equal(d.write(Buffer.from('again')), 'again');
    equal(d.write(Buffer.from([0xc2])), '');
    equal(d.write('text'), 'text');
    equal(d.write(Buffer.from([0xa2])), '¢');
    equal(d.write(Buffer.from([0xc2])), '');
    equal(d.write(Buffer.from([0xc2])), '\ufffd');
    equal(d.end(), '\ufffd');
});

test('UTF-16LE handles odd bytes and split surrogate pairs', () => {
    const d = new StringDecoder('ucs-2');
    equal(d.write(Buffer.from([0x3d, 0xd8])), '');
    equal(d.write(Buffer.from([0x00])), '');
    equal(d.end(Buffer.from([0xde])), '😀');
    equal(d.write(Buffer.from([0x61])), '');
    equal(d.end(), '');
    equal(d.write(Buffer.from([0x3d])), '');
    equal(d.write(Buffer.from([0xd8])), '\ud83d');
    equal(d.end(Buffer.from([0, 0xde])), '\ude00');
});

test('base64 groups bytes and single-byte encodings decode immediately', () => {
    const d = new StringDecoder('base64');
    equal(d.write(Buffer.from([1])), '');
    equal(d.write(Buffer.from([2, 3, 4])), 'AQID');
    equal(d.end(), 'BA==');
    equal(new StringDecoder('base64url').end(Buffer.from([255, 255])), '__8');
    equal(new StringDecoder('latin1').write(new Uint8Array([0xff])), '\u00ff');
    const bytes = new Uint8Array([0, 65, 0]);
    equal(new StringDecoder().write(new DataView(bytes.buffer, 1, 1)), 'A');
    assertThrows(() => new StringDecoder('not-an-encoding'), { code: 'ERR_UNKNOWN_ENCODING' });
    assertThrows(() => new StringDecoder().write(new ArrayBuffer(1)), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
});
