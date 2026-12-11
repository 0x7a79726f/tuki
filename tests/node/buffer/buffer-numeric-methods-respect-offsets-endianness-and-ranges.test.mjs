// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { Buffer } from 'buffer';

test('buffer numeric methods respect offsets endianness and ranges', async () => {
    const backing = Buffer.alloc(40);
    const bytes = backing.subarray(4, 36);

    equal(bytes.writeUInt32BE(0x12345678, 1), 5);
    equal(bytes.readUInt32BE(1), 0x12345678);
    equal(bytes.readUInt32LE(1), 0x78563412);
    bytes.writeIntLE(-12345678, 2, 6);

    equal(bytes.readIntLE(2, 6), -12345678);
    bytes.writeBigUInt64LE(0xffffffffffffffffn, 8);

    equal(bytes.readBigUint64LE(8), 0xffffffffffffffffn);
    bytes.writeBigInt64BE(-123n, 8);

    equal(bytes.readBigInt64BE(8), -123n);
    bytes.writeFloatLE(1.5, 16);

    equal(bytes.readFloatLE(16), 1.5);
    bytes.writeDoubleBE(-Infinity, 20);

    equal(bytes.readDoubleBE(20), -Infinity);
    equal(backing[0], 0);
    equal(backing[39], 0);

    for (const operation of [
        () => bytes.readUInt32LE(31),
        () => bytes.readInt8(-1),
        () => bytes.readUInt8('0'),
        () => bytes.writeUInt8(256),
        () => bytes.writeBigInt64LE(1n << 63n),
        () => bytes.writeBigUInt64LE(-1n),
        () => bytes.readUIntLE(0, 7),
    ]) {
        let threw = false;

        try {
            operation();
        } catch {
            threw = true;
        }

        assert(threw);
    }
});
