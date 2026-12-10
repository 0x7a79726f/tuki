import { Buffer, isUtf8, isAscii } from 'node:buffer';

function record(name, operation) {
    let result;

    try {
        result = { value: operation() };
    } catch (error) {
        result = { error: error.name };
    }

    console.log(
        JSON.stringify({ name, result }, (_, value) =>
            typeof value === 'bigint' ? `${value}n` : value,
        ),
    );
}

const strings = [
    '',
    'plain\0text',
    'é € 💩',
    '\ud800',
    '\udc00',
    '\ud800\ud800\udc00',
    '\udc00\ud800',
    '\ufeffA',
];

for (const text of strings) {
    record(`encode:${JSON.stringify(text)}`, () => [...new TextEncoder().encode(text)]);

    for (let length = 0; length <= 12; length++) {
        record(`encodeInto:${JSON.stringify(text)}:${length}`, () => {
            const backing = new Uint8Array(16).fill(99);
            const result = new TextEncoder().encodeInto(
                text,
                new Uint8Array(backing.buffer, 2, length),
            );

            return [result, [...backing]];
        });
    }
}

for (const value of [undefined, null, 12, true, {}, Symbol(), '\ud800']) {
    record(`encode-coerce:${String(value)}`, () => [...new TextEncoder().encode(value)]);

    record(`decoder-label:${String(value)}`, () => new TextDecoder(value).encoding);
}

for (const name of ['TextEncoder', 'TextDecoder']) {
    const constructor = name === 'TextEncoder' ? TextEncoder : TextDecoder;

    for (const property of name === 'TextEncoder'
        ? ['encoding', 'encode', 'encodeInto']
        : ['encoding', 'fatal', 'ignoreBOM', 'decode']) {
        record(`descriptor:${name}:${property}`, () => {
            const descriptor = Object.getOwnPropertyDescriptor(constructor.prototype, property);

            return [
                descriptor.enumerable,
                descriptor.configurable,
                'writable' in descriptor ? descriptor.writable : undefined,
            ];
        });
    }
}

const labels = [
    'utf-8',
    'unicode-1-1-utf-8',
    ' UTF-8\t',
    'utf-16',
    'utf-16le',
    'utf-16be',
    'ascii',
    'latin1',
    'windows-1252',
    'ibm866',
    'iso-8859-2',
    'iso-8859-3',
    'iso-8859-4',
    'iso-8859-5',
    'iso-8859-6',
    'iso-8859-7',
    'iso-8859-8',
    'iso-8859-8-i',
    'iso-8859-10',
    'iso-8859-13',
    'iso-8859-14',
    'iso-8859-15',
    'iso-8859-16',
    'koi8-r',
    'koi8-u',
    'macintosh',
    'windows-874',
    'windows-1250',
    'windows-1251',
    'windows-1253',
    'windows-1254',
    'windows-1255',
    'windows-1256',
    'windows-1257',
    'windows-1258',
    'x-mac-cyrillic',
    'gbk',
    'gb18030',
    'big5',
    'euc-jp',
    'iso-2022-jp',
    'shift_jis',
    'euc-kr',
    'replacement',
    'iso-2022-cn',
    'utf8',
    'base64',
    'hex',
    'bogus',
];

for (const label of labels) {
    record(`label:${label}`, () => {
        const decoder = new TextDecoder(label);

        return [
            decoder.encoding,
            decoder.fatal,
            decoder.ignoreBOM,
            decoder.decode(new Uint8Array([0, 65])),
        ];
    });
}

const malformedCases = [
    { name: 'empty', bytes: [] },
    { name: 'ascii', bytes: [0x41] },
    { name: 'invalid-leading-byte', bytes: [0xff] },
    { name: 'overlong-utf8', bytes: [0xc0, 0xaf] },
    { name: 'utf8-surrogate', bytes: [0xed, 0xa0, 0x80] },
    { name: 'out-of-range-scalar', bytes: [0xf4, 0x90, 0x80, 0x80] },
    { name: 'incomplete-utf8', bytes: [0xe2, 0x82] },
    { name: 'interrupted-utf8', bytes: [0xe2, 0x41] },
    { name: 'utf8-bom', bytes: [0xef, 0xbb, 0xbf, 0x41] },
    { name: 'utf16le-bom-surrogate-pair', bytes: [0xff, 0xfe, 0x3d, 0xd8, 0xa9, 0xdc] },
    { name: 'utf16be-bom', bytes: [0xfe, 0xff, 0x00, 0x41] },
];

for (const encoding of ['utf-8', 'utf-16le', 'utf-16be']) {
    for (const { name: sampleName, bytes } of malformedCases) {
        for (const fatal of [false, true]) {
            for (const ignoreBOM of [false, true]) {
                record(`decode:${encoding}:${sampleName}:${fatal}:${ignoreBOM}`, () =>
                    new TextDecoder(encoding, { fatal, ignoreBOM }).decode(new Uint8Array(bytes)),
                );
            }

            for (let split = 0; split <= bytes.length; split++) {
                record(`stream:${encoding}:${sampleName}:${fatal}:${split}`, () => {
                    const decoder = new TextDecoder(encoding, { fatal });

                    return [
                        decoder.decode(new Uint8Array(bytes.slice(0, split)), { stream: true }),
                        decoder.decode(new Uint8Array(bytes.slice(split)), { stream: true }),
                        decoder.decode(),
                        decoder.decode(new Uint8Array([65])),
                    ];
                });
            }
        }
    }
}

for (const text of [
    '',
    'a',
    'ab',
    'abc',
    'abcd',
    'YQ',
    'YR==',
    'YQ=',
    'YQ==',
    'YQ===',
    'ab=c',
    'ab==',
    'abcd=',
    '====',
    '_w==',
    '/w==',
    'Y Q\t\n==',
    'YQ\u00a0==',
    'é',
    '\ud800',
    '💩',
]) {
    record(`atob:${text}`, () => atob(text));

    record(`btoa:${text}`, () => btoa(text));
}

const encodings = [
    'utf8',
    'UTF-8',
    'utf16le',
    'ucs2',
    'latin1',
    'binary',
    'ascii',
    'base64',
    'base64url',
    'hex',
    'bogus',
    '',
    null,
    1,
];

for (const encoding of encodings) {
    for (const text of [
        ...strings,
        '12ffz1',
        'a',
        'ab!cd',
        'ab=c',
        'YWJj$%^',
        'YQ====',
        '\u0141'.repeat(4),
    ]) {
        record(`Buffer.from:${encoding}:${JSON.stringify(text)}`, () => [
            ...Buffer.from(text, encoding),
        ]);

        record(`byteLength:${encoding}:${JSON.stringify(text)}`, () =>
            Buffer.byteLength(text, encoding),
        );
    }

    record(`toString:${encoding}`, () =>
        Buffer.from([0, 65, 127, 128, 255, 0xd8, 0, 0]).toString(encoding),
    );

    record(`isEncoding:${encoding}`, () => Buffer.isEncoding(encoding));
}

for (const value of [
    [],
    [257, -1, NaN],
    { length: 2, 0: 255, 1: 256 },
    { type: 'Buffer', data: [0, 255] },
    new Uint16Array([257, 511]),
    new DataView(new ArrayBuffer(4)),
    new String('test'),
    {
        [Symbol.toPrimitive]() {
            return 'value';
        },
    },
]) {
    record(`from-object:${Object.prototype.toString.call(value)}:${JSON.stringify(value)}`, () => [
        ...Buffer.from(value),
    ]);
}

for (const offset of [undefined, null, NaN, -1, 0, 1.9, 4, 5, Infinity, '1']) {
    for (const length of [undefined, -1, 0, 2, NaN, Infinity, '2']) {
        record(`from-ab:${offset}:${length}`, () => [
            ...Buffer.from(new ArrayBuffer(4), offset, length),
        ]);
    }
}

for (const value of [
    undefined,
    null,
    false,
    true,
    0,
    255,
    -1,
    1.9,
    'a',
    'é',
    '',
    Buffer.from('xy'),
    Buffer.alloc(0),
]) {
    for (const offset of [undefined, 0, 1, -1, 4, 5, 1.5, 'hex']) {
        record(`fill:${JSON.stringify(value)}:${offset}`, () => [
            ...Buffer.alloc(4).fill(value, offset),
        ]);
    }
}

for (const offset of [undefined, null, NaN, -10, -1, 0, 1, 3, 9, Infinity, -Infinity, 'utf16le']) {
    for (const value of ['', 'bc', 'b', Buffer.from('b'), 97, {}]) {
        record(`indexOf:${JSON.stringify(value)}:${offset}`, () =>
            Buffer.from('abcabc').indexOf(value, offset),
        );

        record(`lastIndexOf:${JSON.stringify(value)}:${offset}`, () =>
            Buffer.from('abcabc').lastIndexOf(value, offset),
        );
    }

    record(`slice:${offset}`, () => [...Buffer.from('abc').slice(offset)]);

    record(`copy:${offset}`, () => {
        const b = Buffer.alloc(4);
        const n = Buffer.from('abc').copy(b, offset);

        return [n, [...b]];
    });
}

for (const name of [
    'readUInt8',
    'readInt16LE',
    'readUInt32BE',
    'readFloatLE',
    'readDoubleBE',
    'readBigInt64LE',
]) {
    for (const offset of [undefined, 0, 1, 8, -1, '0', null, NaN, 1.5]) {
        record(`${name}:${offset}`, () =>
            Buffer.from([0, 255, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])[name](offset),
        );
    }
}

for (const name of [
    'writeUInt8',
    'writeInt16LE',
    'writeUInt32BE',
    'writeFloatLE',
    'writeDoubleBE',
]) {
    for (const value of [undefined, null, NaN, Infinity, -1, -1.5, 1.5, 256, 65536, '1']) {
        record(`${name}:${value}`, () => {
            const b = Buffer.alloc(8);

            return [b[name](value), [...b]];
        });
    }
}

record('sharing', () => {
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = Buffer.from(a.buffer, 1, 2);
    const c = b.slice(1);

    c[0] = 99;

    const d = Buffer.from(b);

    d[0] = 88;

    return [[...a], [...b], [...c], [...d], b.buffer === a.buffer, Buffer.isBuffer(c)];
});

record('validators', () => [
    isAscii(Buffer.from('a')),
    isAscii(Buffer.from('é')),
    isUtf8(Buffer.from('💩')),
    isUtf8(Buffer.from([255])),
]);

for (const encoding of ['utf8', 'utf16le', 'latin1', 'ascii', 'base64', 'hex', 'bogus', '', null]) {
    for (const text of ['💩', 'é', '\ud800', '1234', '6162', '']) {
        for (const length of [0, 1, 2, 3, 4, 5, 10]) {
            record(`write:${encoding}:${JSON.stringify(text)}:${length}`, () => {
                const b = Buffer.alloc(6, 99);

                return [b.write(text, 1, length, encoding), [...b]];
            });
        }

        record(`fill-encoding:${encoding}:${JSON.stringify(text)}`, () => [
            ...Buffer.alloc(5).fill(text, 1, 4, encoding),
        ]);
    }
}

for (const start of [-1, 0, 1, 3, 4, Infinity, 1.5, undefined]) {
    for (const end of [-1, 0, 1, 3, 4, Infinity, 1.5, undefined]) {
        record(`compare-ranges:${start}:${end}`, () =>
            Buffer.from('abc').compare(Buffer.from('abc'), start, end),
        );

        record(`string-ranges:${start}:${end}`, () =>
            Buffer.from('abc').toString('utf8', start, end),
        );
    }
}

for (const length of [-1, NaN, Infinity, 0, 0.5, 1, 2.5, '1', undefined]) {
    record(`alloc:${length}`, () => [...Buffer.alloc(length)]);

    record(`alloc-fill:${length}`, () => [...Buffer.alloc(length, 'ab', 'bogus')]);
}

record('typed-offsets', () => {
    const data = new Uint8Array([0, 1, 255, 2, 3, 4]);
    const bytes = new Uint8Array(data.buffer, 1, 3);
    const wide = new Uint16Array(data.buffer, 2, 2);

    return [
        [...Buffer.from(bytes)],
        [...Buffer.from(wide)],
        [...Buffer.copyBytesFrom(wide, 1, 1)],
        new TextDecoder().decode(new DataView(data.buffer, 3, 2)),
    ];
});

for (const encoding of ['utf8', 'utf-16le']) {
    record(`fatal-recovery:${encoding}`, () => {
        const decoder = new TextDecoder(encoding, { fatal: true });

        try {
            decoder.decode(new Uint8Array([255]), { stream: true });
        } catch {}

        let value;

        try {
            value = decoder.decode(
                new Uint8Array(encoding === 'utf8' ? [239, 187, 191, 65] : [255, 254, 65, 0]),
                { stream: true },
            );
        } catch (e) {
            value = e.name;
        }

        return value;
    });
}

record('inspect', () => [
    Buffer.alloc(0).inspect(),
    Buffer.from([0, 255]).inspect(),
    Buffer.alloc(51).inspect(),
]);

record('detached-web', () => {
    const buffer = new ArrayBuffer(4),
        view = new Uint8Array(buffer);

    buffer.transfer();

    return [
        new TextDecoder().decode(buffer),
        new TextDecoder().decode(view),
        new TextEncoder().encodeInto('a', view),
    ];
});

record('decoder-detached-by-options', () => {
    const buffer = new ArrayBuffer(2),
        view = new Uint8Array(buffer);

    view.set([65, 66]);

    return new TextDecoder().decode(view, {
        get stream() {
            buffer.transfer();

            return false;
        },
    });
});

for (const encoding of ['bogus', '']) {
    record(`search-buffer-encoding:${encoding}`, () =>
        Buffer.from('abc').indexOf(Buffer.from('a'), 0, encoding),
    );

    record(`search-string-encoding:${encoding}`, () =>
        Buffer.from('abc').indexOf('a', 0, encoding),
    );
}

record('invalid-function-source', () => [...Buffer.from(function (a, b) {})]);
