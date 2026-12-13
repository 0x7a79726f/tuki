import { test, assertThrows, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('Fetch and Stream objects reject structured cloning even with replaced prototypes', () => {
    const objects = [
        new Headers(),
        new FormData(),
        new Request('http://localhost/'),
        new Response(),
        Response.json({ value: 1 }),
        Response.error(),
        new ReadableStream(),
        new WritableStream(),
        new TransformStream(),
    ];
    for (const object of objects) {
        assertThrows(() => structuredClone(object), { name: 'DataCloneError' });
        Object.setPrototypeOf(object, null);
        Object.defineProperty(object, Symbol.toStringTag, { value: 'Object' });
        assertThrows(() => structuredClone({ nested: object }), { name: 'DataCloneError' });
    }
});

test('clone rejection preserves transfer buffers and ignores spoofed platform tags', () => {
    const buffer = new ArrayBuffer(8);
    assertThrows(
        () =>
            structuredClone(
                { response: new Response(), buffer },
                {
                    transfer: [buffer],
                },
            ),
        { name: 'DataCloneError' },
    );
    equal(buffer.byteLength, 8);
    equal(structuredClone({ [Symbol.toStringTag]: 'Response', value: 1 }).value, 1);
});
