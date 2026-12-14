// META: {"runtimes":["tuki"]}
import {
    test,
    assertStrictEquals as equal,
    assertEquals,
    assertThrows,
} from '../../harness/mod.mjs';
test('lazy storage globals do not participate in global enumeration', () => {
    for (const name of ['Storage', 'sessionStorage', 'localStorage']) {
        equal(name in globalThis, true);
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
        equal(descriptor.enumerable, false);
        equal(descriptor.configurable, true);
        equal(Object.keys(globalThis).includes(name), false);
    }
    // Node's upstream common helper checks enumerable global values on exit.
    // Do not force either storage getter while scanning these values.
    for (const name in globalThis) {
        if (name === 'localStorage' || name === 'sessionStorage')
            throw new Error('Storage getter unexpectedly participates in global enumeration');
    }
    assertThrows(() => localStorage, { name: 'SecurityError' });
});

test('sessionStorage methods, named properties and UTF-16', () => {
    const storage = sessionStorage;
    storage.clear();
    equal(storage instanceof Storage, true);
    equal(storage.getItem('absent'), null);
    storage.setItem('a', 'one');
    storage.b = 2;
    equal(storage.b, '2');
    equal(storage.length, 2);
    equal(storage.key(0), 'a');
    equal(storage.key(1), 'b');
    assertEquals(Object.keys(storage), ['a', 'b']);
    storage.setItem('a', 'changed');
    equal(storage.key(0), 'a');
    storage.setItem('\ud800', '\u0000\udfff');
    equal(storage.getItem('\ud800'), '\u0000\udfff');
    delete storage.b;
    equal(storage.b, undefined);
    storage.clear();
    equal(storage.length, 0);
    assertThrows(() => new Storage());
    assertThrows(() => localStorage, { name: 'SecurityError' });
});
