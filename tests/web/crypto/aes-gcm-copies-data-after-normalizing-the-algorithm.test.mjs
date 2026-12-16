// META: {"runtimes":["tuki"]}
// Node 24 copies the data before it reads the algorithm dictionary.
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('AES-GCM encrypts data changed by an algorithm getter', async () => {
    const raw = new Uint8Array(16);
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    const iv = new Uint8Array(12);
    const data = new Uint8Array([1, 2, 3, 4]);
    const algorithm = {
        name: 'AES-GCM',
        get iv() {
            data[0] = 255;
            return iv;
        },
    };

    const encrypted = await crypto.subtle.encrypt(algorithm, key, data);
    const decrypted = new Uint8Array(
        await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, encrypted),
    );

    equal(decrypted.join(), '255,2,3,4');
});
