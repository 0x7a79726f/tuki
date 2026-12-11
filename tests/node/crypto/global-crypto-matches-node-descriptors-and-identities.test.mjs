// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from '../../web/crypto/helpers.mjs';
import nodeCrypto, { getRandomValues, subtle, webcrypto } from 'node:crypto';
import bare from 'crypto';
import { createRequire } from 'node:module';

test('global crypto matches node descriptors and identities', async () => {
    // Inline entrypoints have no file identity, so require() resolves from the cwd.
    const require = createRequire(`${process.cwd()}/`);
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

    equal(descriptor.get.name, 'get crypto');
    equal(descriptor.set, undefined);
    equal(descriptor.enumerable, true);
    equal(descriptor.configurable, true);

    for (const name of ['Crypto', 'CryptoKey', 'SubtleCrypto']) {
        const constructor = Object.getOwnPropertyDescriptor(globalThis, name);

        equal(constructor.writable, true);
        equal(constructor.enumerable, false);
        equal(constructor.configurable, true);
    }

    equal(crypto, webcrypto);
    equal(crypto.subtle, subtle);
    equal(bare, nodeCrypto);
    equal(require('crypto'), require('node:crypto'));
    equal(require('crypto').webcrypto, crypto);
    assert(getRandomValues !== crypto.getRandomValues, 'separate functions');
    assert(crypto instanceof Crypto && subtle instanceof SubtleCrypto, 'instances');
    equal(Object.prototype.toString.call(crypto), '[object Crypto]');
    equal(Object.prototype.toString.call(subtle), '[object SubtleCrypto]');
});
