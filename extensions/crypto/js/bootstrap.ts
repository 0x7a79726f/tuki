import { Crypto, CryptoKey, SubtleCrypto, crypto } from 'tuki:crypto/interfaces';
import { defineGlobal } from 'tuki:core/bootstrap';
import { primordials } from 'tuki:core/primordials';

const { ObjectDefineProperty, ObjectGetOwnPropertyDescriptor } = primordials;

defineGlobal('Crypto', Crypto);
defineGlobal('CryptoKey', CryptoKey);
defineGlobal('SubtleCrypto', SubtleCrypto);

// `crypto` is a read-only attribute of the global scope, so it is an enumerable
// accessor without a setter.
ObjectDefineProperty(globalThis, 'crypto', {
    get: ObjectGetOwnPropertyDescriptor(
        {
            get crypto() {
                return crypto;
            },
        },
        'crypto',
    ).get,
    enumerable: true,
    configurable: true,
});
