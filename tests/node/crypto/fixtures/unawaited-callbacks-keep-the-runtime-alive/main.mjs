import { assert } from '../harness/scenario.mjs';
let remaining = 3;
function finish() {
    if (--remaining !== 0) return;

    assert(scryptKey.length === 32, 'scrypt callback ran');
    assert(pbkdf2Key === 'ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957', 'pbkdf2 callback ran');
    assert(nestedLength === 16 * 1024 + 1, 'nested callback ran');
    assert(digestLength === 20, 'digest settled');

    console.log('@@TUKI_SCENARIO_COMPLETE@@');
}

const crypto = await import('node:crypto');

crypto.scrypt('password', 'salt', 16, (error, key) => {
    globalThis.scryptKey = key.toString('hex');
    finish();
});
crypto.pbkdf2('password', 'salt', 2, 20, 'sha1', (error, key) => {
    globalThis.pbkdf2Key = key.toString('hex');

    crypto.randomBytes(16 * 1024 + 1, (error, bytes) => {
        globalThis.nestedLength = bytes.length;
        finish();
    });
});
crypto.subtle.digest('SHA-1', new Uint8Array(32 * 1024)).then((digest) => {
    globalThis.digestLength = digest.byteLength;
    finish();
});
