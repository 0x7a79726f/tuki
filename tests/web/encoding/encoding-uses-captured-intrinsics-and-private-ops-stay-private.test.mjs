// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('encoding uses captured intrinsics and private ops stay private', async () => {
    const OriginalUint8Array = Uint8Array;
    const data = new OriginalUint8Array([65]);

    Object.setPrototypeOf = () => {
        throw new Error('mutable prototype op');
    };
    DataView.prototype.getUint32 = () => {
        throw new Error('mutable DataView');
    };
    DataView.prototype.getUint32LE = () => {
        throw new Error('mutable DataView');
    };
    Uint8Array.prototype.set = () => {
        throw new Error('mutable typed array');
    };
    String.prototype.charCodeAt = () => {
        throw new Error('mutable string');
    };
    globalThis.Uint8Array = null;
    globalThis.ArrayBuffer = null;

    const { Buffer } = await import('buffer');

    equal(new TextDecoder().decode(data), 'A');
    equal(Buffer.from('test').toString(), 'test');
    equal(Buffer.concat([Buffer.from('a'), Buffer.from('b')]).toString(), 'ab');
    equal(Buffer.alloc(4).readUInt32LE(), 0);

    for (const name of [
        'tuki:core/buffer',
        'tuki:core/bytes',
        'tuki:core/encoding',
        'tuki:core/fs',
    ]) {
        let denied = false;

        try {
            await import(name);
        } catch {
            denied = true;
        }

        assert(denied);
    }

    assert(!('bufferFrom' in (await import('buffer'))));
});
