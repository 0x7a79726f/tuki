// META: {"runtimes":["tuki","generic"]}
import { test, assert, assertEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('FileReader exposes File API state, constants, and progress events', async () => {
    const reader = new FileReader();
    const blob = new Blob(['hello'], { type: 'text/plain' });
    const events = [];
    let finished;
    const loadend = new Promise((resolve) => (finished = resolve));

    equal(reader.readyState, FileReader.EMPTY);
    equal(reader.result, null);
    equal(reader.error, null);
    assert(reader instanceof EventTarget);
    equal(FileReader.EMPTY, 0);
    equal(FileReader.LOADING, 1);
    equal(FileReader.DONE, 2);

    for (const type of ['loadstart', 'progress', 'load', 'loadend']) {
        reader.addEventListener(type, (event) => {
            events.push(type);
            assert(event instanceof ProgressEvent);
            equal(event.lengthComputable, true);
            equal(event.total, blob.size);
            equal(event.bubbles, false);
            equal(event.cancelable, false);
            equal(event.isTrusted, true);
            equal(event.loaded, type === 'loadstart' ? 0 : blob.size);
            if (type === 'loadstart' || type === 'progress') {
                equal(reader.readyState, FileReader.LOADING);
                equal(reader.result, null);
            } else {
                equal(reader.readyState, FileReader.DONE);
                equal(reader.result, 'hello');
            }
            if (type === 'loadend') finished();
        });
    }

    reader.readAsText(blob);
    equal(reader.readyState, FileReader.LOADING);
    equal(reader.result, null);
    await loadend;

    equal(reader.readyState, FileReader.DONE);
    equal(reader.result, 'hello');
    equal(reader.error, null);
    equal(events.join(','), 'loadstart,progress,load,loadend');
});

test('FileReader reads arrays, text encodings, binary strings, and data URLs', async () => {
    const bytes = new Uint8Array([0x68, 0xe9, 0xff]);
    const reader = new FileReader();
    const blob = new Blob([bytes], { type: 'text/plain;charset=windows-1252' });

    async function read(method, value = blob, encoding = undefined) {
        const done = new Promise((resolve) => {
            reader.onloadend = resolve;
        });
        if (encoding === undefined) reader[method](value);
        else reader[method](value, encoding);
        await done;
        return reader.result;
    }

    equal(await read('readAsText'), 'héÿ');
    equal(await read('readAsText', blob, 'utf-8'), 'h��');
    const arrayBuffer = await read('readAsArrayBuffer');
    assert(arrayBuffer instanceof ArrayBuffer);
    equal([...new Uint8Array(arrayBuffer)].join(','), '104,233,255');
    const binary = await read('readAsBinaryString');
    equal(
        [binary.charCodeAt(0), binary.charCodeAt(1), binary.charCodeAt(2)].join(','),
        '104,233,255',
    );
    equal(await read('readAsDataURL'), 'data:text/plain;charset=windows-1252;base64,aOn/');

    // A BOM overrides both an explicit encoding and the MIME charset.
    equal(
        await read(
            'readAsText',
            new Blob([new Uint8Array([0xef]), new Uint8Array([0xbb, 0xbf, 0x61])]),
            'windows-1252',
        ),
        'a',
    );
    equal(
        await read('readAsText', new Blob([new Uint8Array([0xff, 0xfe, 0x61, 0])]), 'utf-8'),
        'a',
    );
    equal(
        await read(
            'readAsText',
            new Blob([new Uint8Array([0xfe, 0xff, 0, 0x61])], {
                type: 'text/plain;charset=windows-1252',
            }),
        ),
        'a',
    );
    equal(await read('readAsText', blob, 'unknown-label'), 'héÿ');

    const untyped = new FileReader();
    const dataUrl = new Promise((resolve) => (untyped.onloadend = resolve));
    untyped.readAsDataURL(new Blob(['ok']));
    await dataUrl;
    equal(untyped.result, 'data:;base64,b2s=');
});

test('FileReader validates arguments and rejects reads while loading', () => {
    const reader = new FileReader();
    assertThrows(() => reader.readAsArrayBuffer(), TypeError);
    assertThrows(() => reader.readAsText({}), TypeError);

    reader.readAsArrayBuffer(new Blob());
    assertThrows(() => reader.readAsText(new Blob()), { name: 'InvalidStateError' });
    reader.abort();

    let converted = false;
    assertThrows(
        () =>
            FileReader.prototype.readAsText.call({}, new Blob(), {
                toString() {
                    converted = true;
                    return 'utf-8';
                },
            }),
        TypeError,
    );
    equal(converted, false);
});

test('FileReader abort cancels a pending read and reports abort then loadend', async () => {
    const reader = new FileReader();
    const events = [];
    const done = new Promise((resolve) => {
        reader.onabort = () => events.push('abort');
        reader.onload = () => events.push('load');
        reader.onloadend = () => {
            events.push('loadend');
            resolve();
        };
    });

    reader.readAsText(new Blob(['never read']));
    reader.abort();
    await done;

    equal(reader.readyState, FileReader.DONE);
    equal(reader.result, null);
    equal(reader.error, null);
    equal(events.join(','), 'abort,loadend');
});

test('FileReader abort from loadstart cancels later progress and load events', async () => {
    const reader = new FileReader();
    const events = [];
    const done = new Promise((resolve) => {
        reader.onloadstart = () => {
            events.push('loadstart');
            reader.abort();
        };
        reader.onabort = () => events.push('abort');
        reader.onprogress = () => events.push('progress');
        reader.onload = () => events.push('load');
        reader.onloadend = () => {
            events.push('loadend');
            resolve();
        };
    });

    reader.readAsArrayBuffer(new Blob(['data']));
    await done;

    equal(events.join(','), 'loadstart,abort,loadend');
    equal(reader.result, null);
});

test('FileReader progress can abort before completion, including from a microtask', async () => {
    for (const deferred of [false, true]) {
        const reader = new FileReader();
        const events = [];
        const done = new Promise((resolve) => {
            reader.onloadstart = () => events.push('loadstart');
            reader.onprogress = () => {
                events.push('progress');
                equal(reader.readyState, FileReader.LOADING);
                equal(reader.result, null);
                assertThrows(() => reader.readAsText(new Blob()), { name: 'InvalidStateError' });
                if (deferred) queueMicrotask(() => reader.abort());
                else reader.abort();
            };
            reader.onabort = (event) => {
                events.push('abort');
                equal(event.loaded, 3);
                equal(event.total, 3);
            };
            reader.onload = () => events.push('load');
            reader.onloadend = () => {
                events.push('loadend');
                resolve();
            };
        });

        reader.readAsText(new Blob(['abc']));
        await done;
        equal(reader.readyState, FileReader.DONE);
        equal(reader.result, null);
        equal(events.join(','), 'loadstart,progress,abort,loadend');
    }
});

test('FileReader can restart after abort without delivering the previous loadend', async () => {
    const reader = new FileReader();
    const events = [];
    const done = new Promise((resolve) => {
        reader.onabort = () => {
            events.push('abort');
            reader.readAsText(new Blob(['second']));
        };
        reader.onload = () => events.push(reader.result);
        reader.onloadend = () => {
            events.push('loadend');
            resolve();
        };
    });

    reader.readAsText(new Blob(['first']));
    reader.abort();
    await done;
    equal(events.join(','), 'abort,second,loadend');
});

test('FileReader reads independently and fires trusted events without inherited options', async () => {
    const first = new FileReader();
    const second = new FileReader();
    const done = Promise.all([
        new Promise((resolve) => (first.onloadend = resolve)),
        new Promise((resolve) => (second.onloadend = resolve)),
    ]);

    Object.defineProperty(Object.prototype, 'bubbles', {
        configurable: true,
        get() {
            throw new Error('Inherited event option was read');
        },
    });
    try {
        first.readAsText(new Blob(['first']));
        second.readAsText(new Blob());
        await done;
    } finally {
        delete Object.prototype.bubbles;
    }
    equal(first.result, 'first');
    equal(second.result, '');
});

test('FileReader read chaining from load suppresses the first loadend', async () => {
    const reader = new FileReader();
    const events = [];
    const done = new Promise((resolve) => {
        reader.onload = () => {
            events.push(`load:${reader.result}`);
            if (reader.result === 'first') reader.readAsText(new Blob(['second']));
        };
        reader.onloadend = () => {
            events.push('loadend');
            if (reader.result === 'second') resolve();
        };
    });

    reader.readAsText(new Blob(['first']));
    await done;

    equal(events.join(','), 'load:first,load:second,loadend');
});

test('ProgressEvent follows Web IDL defaults and validates its receiver', () => {
    const event = new ProgressEvent('progress');

    equal(event.lengthComputable, false);
    equal(event.loaded, 0);
    equal(event.total, 0);
    assertThrows(
        () => Object.getOwnPropertyDescriptor(ProgressEvent.prototype, 'loaded').get.call({}),
        TypeError,
    );
});
