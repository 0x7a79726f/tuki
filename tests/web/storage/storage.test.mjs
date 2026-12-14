// META: {"runtimes":["tuki"]}
import {
    test,
    assertStrictEquals as equal,
    assertEquals,
    assertThrows,
} from '../../harness/mod.mjs';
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
