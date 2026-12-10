#![cfg(feature = "standard")]

mod support;

use support::{Fixture, js_path, run};

#[tokio::test]
async fn utf8_encoder_handles_surrogates_and_complete_scalars() {
    run(r#"
        const encoder = new TextEncoder('ignored');

        equal(encoder.encoding, 'utf-8');
        equal(encoder.encode().length, 0);
        equal(
            [...encoder.encode('\ud800A\udc00💩')].join(','),
            '239,191,189,65,239,191,189,240,159,146,169',
        );

        for (let length = 0; length < 10; length++) {
            const backing = new Uint8Array(15).fill(99);
            const destination = new Uint8Array(backing.buffer, 2, length);
            const { read, written } = encoder.encodeInto('A💩é\ud800', destination);

            equal(
                [...destination.slice(0, written)].join(','),
                [...encoder.encode('A💩é\ud800'.slice(0, read))].join(','),
            );

            equal(backing[1], 99);
            equal(backing[2 + length], 99);
            assert(written <= length);
        }

        const shared = new Uint8Array(new SharedArrayBuffer(4));

        equal(encoder.encodeInto('💩', shared).written, 4);
        equal([...shared].join(','), '240,159,146,169');

        for (const bad of [new Uint16Array(4), new DataView(new ArrayBuffer(4)), [], null]) {
            let threw = false;

            try {
                encoder.encodeInto('test', bad);
            } catch (error) {
                threw = error instanceof TypeError;
            }

            assert(threw);
        }
    "#)
    .await;
}

#[tokio::test]
async fn decoder_labels_views_and_whatwg_latin1_are_distinct_from_node() {
    run(r#"
        import { Buffer } from 'buffer';

        equal(new TextDecoder(' \tUtF-8\n').encoding, 'utf-8');
        equal(new TextDecoder('ascii').encoding, 'windows-1252');
        equal(new TextDecoder('latin1').decode(new Uint8Array([0x80])), '€');
        equal(Buffer.from([0x80]).toString('latin1'), '\x80');
        equal(Buffer.from([0xff]).toString('ascii'), '\x7f');

        const data = new Uint8Array([99, 65, 66, 99]);

        equal(new TextDecoder().decode(new DataView(data.buffer, 1, 2)), 'AB');
        equal(new TextDecoder().decode(new Uint16Array(data.buffer, 0, 2)), 'cABc');
        Object.defineProperty(data, 'byteOffset', { value: 10000 });

        equal(new TextDecoder().decode(data), 'cABc');

        const shared = new Uint8Array(new SharedArrayBuffer(2));

        shared.set([65, 66]);

        equal(new TextDecoder().decode(shared), 'AB');

        for (const label of [
            'not-encoding',
            'base64',
            'hex',
            'replacement',
            'iso-2022-cn',
            'utf-32',
            '\u00a0utf-8',
        ]) {
            let threw = false;

            try {
                new TextDecoder(label);
            } catch (error) {
                threw = error instanceof RangeError;
            }

            assert(threw, label);
        }

        equal(new TextDecoder('shift_jis').decode(new Uint8Array([0x82, 0xa0])), 'あ');
        equal(new TextDecoder('utf-16be').decode(new Uint8Array([0, 65])), 'A');
    "#)
    .await;
}

#[tokio::test]
async fn decoder_streams_bom_fatal_and_reset_state() {
    run(r#"
        const decoder = new TextDecoder();

        equal(decoder.decode(new Uint8Array([0xef]), { stream: true }), '');
        equal(decoder.decode(new Uint8Array([0xbb, 0xbf, 0xf0, 0x9f]), { stream: true }), '');
        equal(decoder.decode(new Uint8Array([0x92, 0xa9])), '💩');
        equal(decoder.decode(new Uint8Array([0xef, 0xbb, 0xbf, 65])), 'A');
        equal(
            new TextDecoder('utf8', { ignoreBOM: true }).decode(new Uint8Array([0xef, 0xbb, 0xbf])),
            '\ufeff',
        );

        equal(decoder.decode(new Uint8Array([0xe2]), { stream: true }), '');
        equal(decoder.decode(), '\ufffd');

        const fatal = new TextDecoder('utf8', { fatal: true });

        assert(fatal.fatal);
        assert(!fatal.ignoreBOM);

        let threw = false;

        try {
            fatal.decode(new Uint8Array([0xff]));
        } catch (error) {
            threw = error instanceof TypeError;
        }

        assert(threw);
        equal(fatal.decode(new Uint8Array([65])), 'A');

        const wide = new TextDecoder('utf-16le');

        equal(wide.decode(new Uint8Array([0xff]), { stream: true }), '');
        equal(wide.decode(new Uint8Array([0xfe, 0x3d, 0xd8]), { stream: true }), '');
        equal(wide.decode(new Uint8Array([0xa9, 0xdc])), '💩');
        equal(wide.decode(new Uint8Array([0])), '\ufffd');
    "#)
    .await;
}

#[tokio::test]
async fn web_encoding_validates_brands_and_arguments() {
    run(r#"
        for (const operation of [
            () => TextEncoder(),
            () => TextDecoder(),
            () => TextEncoder.prototype.encode.call({}),
            () => TextDecoder.prototype.decode.call({}),
            () => new TextEncoder().encode(Symbol()),
            () => new TextDecoder(Symbol()),
            () => new TextDecoder('utf8', 1),
            () => new TextDecoder().decode(null),
            () => new TextDecoder().decode([], {}),
        ]) {
            let threw = false;

            try {
                operation();
            } catch (error) {
                threw = error instanceof TypeError;
            }

            assert(threw);
        }

        equal(new TextDecoder().decode(), '');
        equal(new TextDecoder().decode(new Uint8Array([65]), null), 'A');
        equal(new TextDecoder().decode(new TextEncoder().encode(null)), 'null');
        equal(typeof TextEncoderStream, 'undefined');
        equal(typeof TextDecoderStream, 'undefined');
    "#)
    .await;
}

#[tokio::test]
async fn base64_globals_are_strict_binary_strings() {
    run(r#"
        let binary = '';

        for (let i = 0; i < 256; i++) binary += String.fromCharCode(i);

        equal(atob(btoa(binary)), binary);
        equal(atob(' Y Q ==\t\n'), 'a');
        equal(atob('YQ'), 'a');
        equal(atob('YR=='), 'a');

        for (const input of ['a', '===', 'YQ===', '_w==', 'YQ=Z', 'YQ\u00a0==', '💩']) {
            let threw = false;

            try {
                atob(input);
            } catch (error) {
                threw =
                    error instanceof DOMException &&
                    error.name === 'InvalidCharacterError' &&
                    error.code === 5;
            }

            assert(threw, input);
        }

        for (const input of ['Ā', '\ud800', '💩']) {
            let threw = false;

            try {
                btoa(input);
            } catch (error) {
                threw = error instanceof DOMException && error.name === 'InvalidCharacterError';
            }

            assert(threw);
        }

        for (const operation of [
            () => atob(),
            () => btoa(),
            () => atob(Symbol()),
            () => btoa(Symbol()),
        ]) {
            let threw = false;

            try {
                operation();
            } catch (error) {
                threw = error instanceof TypeError;
            }

            assert(threw);
        }
    "#)
    .await;
}

#[tokio::test]
async fn buffer_construction_sharing_and_binary_encodings() {
    run(r#"
        import { Buffer, isAscii, isUtf8 } from 'node:buffer';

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
    "#)
    .await;
}

#[tokio::test]
async fn buffer_methods_validate_and_preserve_memory_semantics() {
    run(r#"
        import { Buffer } from 'buffer';

        const bytes = Buffer.from('abcdef');

        equal(bytes.copy(bytes, 1, 0, 5), 5);
        equal(bytes.toString(), 'aabcde');
        equal(
            Buffer.concat([Buffer.from('ab'), Buffer.from('cd')], 6).toString('hex'),
            '616263640000',
        );
        equal(Buffer.alloc(5, 'ab').toString(), 'ababa');
        equal(Buffer.from('abcabc').indexOf('bc'), 1);
        equal(Buffer.from('abcabc').lastIndexOf('bc'), 4);
        assert(Buffer.from('abc').equals(Buffer.from('abc')));
        equal(Buffer.compare(Buffer.from('a'), Buffer.from('b')), -1);
        equal(Buffer.from([1, 2, 3, 4]).swap16().toString('hex'), '02010403');
        equal(Buffer.byteLength('💩'), 4);
        equal(Buffer.byteLength('💩', 'utf16le'), 4);

        const target = Buffer.alloc(3);

        equal(target.write('💩'), 0);
        equal(target.toString('hex'), '000000');
        equal(target.write('é'), 2);
        equal(target.toString('hex'), 'c3a900');

        for (const operation of [
            () => Buffer.alloc(-1),
            () => Buffer.alloc('1'),
            () => Buffer.from(1),
            () => Buffer.from(function (a, b) {}),
            () => Buffer.from('a', 'bogus'),
            () => target.fill('a', -1),
            () => target.write('a', -1),
            () => target.swap16(),
        ]) {
            let threw = false;

            try {
                operation();
            } catch {
                threw = true;
            }

            assert(threw);
        }

        equal(JSON.stringify(Buffer.from([0, 255])), '{"type":"Buffer","data":[0,255]}');
    "#)
    .await;
}

#[tokio::test]
async fn buffer_numeric_methods_respect_offsets_endianness_and_ranges() {
    run(r#"
        import { Buffer } from 'buffer';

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
    "#)
    .await;
}

#[tokio::test]
async fn filesystem_uses_buffers_and_snapshots_async_writes() {
    let fixture = Fixture::new();
    let path = js_path(&fixture.path("binary.bin"));
    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            &r#"
                import { Buffer } from 'buffer';
                import { readFileSync, writeFileSync, readFile, writeFile } from 'fs';
                import { readFile as read, writeFile as write } from 'fs/promises';

                const path = __PATH__;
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
                    writeFile(path, '💩', 'utf16le', (error) =>
                        error ? reject(error) : resolve(),
                    ),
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
            "#
            .replace("__PATH__", &path),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn encoding_uses_captured_intrinsics_and_private_ops_stay_private() {
    run(r#"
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
    "#)
    .await;
}

#[tokio::test]
async fn fatal_stream_errors_reset_bom_and_decoder_state() {
    run(r#"
        const d = new TextDecoder('utf8', { fatal: true });
        let threw = false;

        try {
            d.decode(new Uint8Array([0xef, 0xbb, 0xbf, 255]), { stream: true });
        } catch {
            threw = true;
        }

        assert(threw);
        equal(d.decode(new Uint8Array([0xef, 0xbb, 0xbf, 65]), { stream: true }), 'A');
        equal(d.decode(), '');
    "#)
    .await;
}

#[tokio::test]
async fn legacy_decoders_follow_whatwg_even_where_node_icu_differs() {
    run(r#"
        equal(new TextDecoder('shift_jis').decode(new Uint8Array([0x80])), '\x80');
        equal(new TextDecoder('big5').decode(new Uint8Array([0x80, 0xff])), '\ufffd\ufffd');
        equal(new TextDecoder('euc-jp').decode(new Uint8Array([0x80, 0x81])), '\ufffd\ufffd');
        equal(new TextDecoder('euc-kr').decode(new Uint8Array([0x80, 0x81])), '\ufffd\ufffd');
        equal(
            new TextDecoder('x-user-defined').decode(new Uint8Array([0x7f, 0x80, 0xff])),
            '\x7f\uf780\uf7ff',
        );
    "#)
    .await;
}

#[tokio::test]
async fn lazily_loaded_buffer_does_not_use_mutable_array_iteration() {
    run(r#"
        Array.prototype[Symbol.iterator] = () => {
            throw new Error('mutated array iterator');
        };

        const { Buffer } = await import('buffer');

        equal(Buffer.from('safe').toString(), 'safe');
        equal(Buffer.alloc(4).readUInt32BE(), 0);
    "#)
    .await;
}

#[tokio::test]
async fn detached_web_buffers_are_empty_and_buffer_construction_rejects_detachment() {
    run(r#"
        import { Buffer } from 'buffer';

        const ab = new ArrayBuffer(4);
        const view = new Uint8Array(ab);

        ab.transfer();

        equal(new TextDecoder().decode(ab), '');
        equal(new TextDecoder().decode(view), '');
        equal(new TextEncoder().encodeInto('a', view).written, 0);

        for (const operation of [() => Buffer.from(ab)]) {
            let threw = false;

            try {
                operation();
            } catch (error) {
                threw = error instanceof TypeError;
            }

            assert(threw);
        }

        equal(new TextDecoder().decode(new Uint8Array(0)), '');
        equal(new TextDecoder().decode(new Uint8Array(new ArrayBuffer(1), 1, 0)), '');
    "#)
    .await;
}

#[tokio::test]
async fn decoder_state_is_independent_across_instances_and_runtimes() {
    let mut first = tuki_runtime::builder().build().unwrap();
    let mut second = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run(
            &mut first,
            r#"
                globalThis.decoder = new TextDecoder();

                equal(decoder.decode(new Uint8Array([0xf0, 0x9f]), { stream: true }), '');

                const other = new TextDecoder();

                equal(other.decode(new Uint8Array([65])), 'A');
            "#,
        )
        .await
        .unwrap();
    Fixture::new()
        .run(
            &mut second,
            r#"
                assert(!('decoder' in globalThis));
                equal(new TextDecoder().decode(new Uint8Array([0x92, 0xa9])), '\ufffd\ufffd');
            "#,
        )
        .await
        .unwrap();
    Fixture::new()
        .run(
            &mut first,
            "equal(decoder.decode(new Uint8Array([0x92,0xa9])), '💩');",
        )
        .await
        .unwrap();
    first.run_gc();
    second.run_gc();
}
