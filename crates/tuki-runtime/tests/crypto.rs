#![cfg(feature = "crypto")]

use std::time::Duration;

use tuki_runtime::Tuki;

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }

    function equal(actual, expected) {
        if (!Object.is(actual, expected)) {
            throw new Error(`${String(actual)} !== ${String(expected)}`);
        }
    }
"#;

// Rejection and exception checks shared by the scripts below.
const HELPERS: &str = r#"
    function throwsLike(operation, expected) {
        try {
            operation();
        } catch (error) {
            for (const key of Object.keys(expected)) {
                if (error[key] !== expected[key]) {
                    throw new Error(`${key}: ${error[key]} !== ${expected[key]}`);
                }
            }

            return;
        }

        throw new Error('Expected an exception');
    }

    async function rejectsLike(promise, expected) {
        try {
            await promise;
        } catch (error) {
            for (const key of Object.keys(expected)) {
                if (error[key] !== expected[key]) {
                    throw new Error(`${key}: ${error[key]} !== ${expected[key]}`);
                }
            }

            return;
        }

        throw new Error('Expected a rejection');
    }

    // TextEncoder belongs to the encoding extension, which crypto-only runtimes lack.
    function ascii(text) {
        return Uint8Array.from(text, (character) => character.charCodeAt(0));
    }

    function hex(buffer) {
        return Array.from(new Uint8Array(buffer), (byte) => {
            return byte.toString(16).padStart(2, '0');
        }).join('');
    }
"#;

async fn execute(runtime: &mut Tuki, source: &str) {
    tokio::time::timeout(
        Duration::from_secs(10),
        runtime.execute_main(&format!("{ASSERT}\n{HELPERS}\n{source}"), None),
    )
    .await
    .expect("Runtime failed to terminate")
    .unwrap();
}

// Keep the conformance assertions above the engine failure intact. A fix upstream
// becomes an unexpected pass, and a different exception remains a test failure.
async fn execute_with_known_tla_failure(runtime: &mut Tuki, source: &str) {
    let result = tokio::time::timeout(
        Duration::from_secs(10),
        runtime.execute_main(&format!("{ASSERT}\n{HELPERS}\n{source}"), None),
    )
    .await
    .expect("Runtime failed to terminate");

    match result {
        Err(tuki_core::error::TukiError::Exception(message)) => {
            assert_eq!(message, "Error: then used\n    at tuki:main:62:23");
        }
        result => panic!("Expected the pinned LibJS top-level await failure, received {result:?}"),
    }
}

#[cfg(feature = "node")]
#[tokio::test]
async fn unawaited_callbacks_keep_the_runtime_alive() {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    execute(
        &mut runtime,
        r#"
        const crypto = await import('node:crypto');

        crypto.scrypt('password', 'salt', 16, (error, key) => {
            globalThis.scryptKey = key.toString('hex');
        });
        crypto.pbkdf2('password', 'salt', 2, 20, 'sha1', (error, key) => {
            globalThis.pbkdf2Key = key.toString('hex');

            crypto.randomBytes(16 * 1024 + 1, (error, bytes) => {
                globalThis.nestedLength = bytes.length;
            });
        });
        crypto.subtle.digest('SHA-1', new Uint8Array(32 * 1024)).then((digest) => {
            globalThis.digestLength = digest.byteLength;
        });
    "#,
    )
    .await;

    execute(
        &mut runtime,
        r#"
        assert(scryptKey.length === 32, 'scrypt callback ran');
        assert(pbkdf2Key === 'ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957', 'pbkdf2 callback ran');
        assert(nestedLength === 16 * 1024 + 1, 'nested callback ran');
        assert(digestLength === 20, 'digest settled');
    "#,
    )
    .await;
}

#[tokio::test]
async fn runtimes_keep_independent_crypto_objects() {
    let mut first = tuki_runtime::builder().build().unwrap();
    let mut second = tuki_runtime::builder().build().unwrap();

    execute(
        &mut first,
        r#"
        crypto.marker = 1;
        Crypto.prototype.extra = 2;
        globalThis.firstKey = await crypto.subtle.generateKey(
            { name: 'HMAC', hash: 'SHA-256' },
            true,
            ['sign'],
        );
    "#,
    )
    .await;

    execute(
        &mut second,
        r#"
        assert(crypto.marker === undefined, 'instance state leaked');
        assert(Crypto.prototype.extra === undefined, 'prototype state leaked');
        assert(!('firstKey' in globalThis), 'global leaked');
    "#,
    )
    .await;

    execute(
        &mut first,
        r#"
        const signature = await crypto.subtle.sign('HMAC', firstKey, new Uint8Array(1));

        assert(signature.byteLength === 32 && crypto.marker === 1, 'first runtime kept state');
    "#,
    )
    .await;
}

#[cfg(feature = "node")]
#[tokio::test]
async fn cancelled_execution_ignores_pending_key_derivation() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let cancelled = tokio::time::timeout(
        Duration::from_millis(20),
        runtime.execute_main(
            r#"
            const crypto = await import('node:crypto');

            for (let index = 0; index < 8; index++) {
                crypto.scrypt('password', 'salt', 32, { N: 2 ** 14 }, () => {
                    throw new Error('stale scrypt completion');
                });
            }

            crypto.subtle.digest('SHA-256', new Uint8Array(1 << 20)).then(() => {
                globalThis.stale = true;
            });
            await new Promise(() => {});
        "#,
            None,
        ),
    )
    .await;

    assert!(cancelled.is_err());

    execute(
        &mut runtime,
        r#"
        const { pbkdf2Sync, scryptSync } = await import('node:crypto');
        const digest = await crypto.subtle.digest('SHA-1', new Uint8Array(0));

        assert(digest.byteLength === 20, 'runtime remains usable');
        assert(globalThis.stale === undefined, 'stale completion ran');
        assert(scryptSync('', '', 4, { N: 16, r: 1, p: 1 }).length === 4, 'scrypt');
        assert(pbkdf2Sync('p', 's', 1, 4, 'sha1').length === 4, 'pbkdf2');
    "#,
    )
    .await;

    drop(runtime);

    // Dropping a runtime with blocking work in flight must not affect other runtimes.
    let mut dropped = tuki_runtime::builder().build().unwrap();
    let _ = tokio::time::timeout(
        Duration::from_millis(10),
        dropped.execute_main(
            r#"
            const crypto = await import('node:crypto');

            crypto.scrypt('password', 'salt', 32, () => {});
            await new Promise(() => {});
        "#,
            None,
        ),
    )
    .await;

    drop(dropped);

    let mut fresh = tuki_runtime::builder().build().unwrap();

    execute(
        &mut fresh,
        "assert((await crypto.subtle.digest('SHA-1', new Uint8Array(1))).byteLength === 20);",
    )
    .await;
}

#[test]
fn web_crypto_requires_the_webidl_extension() {
    let error = Tuki::builder()
        .extension(tuki_crypto::init())
        .build()
        .err()
        .unwrap()
        .to_string();

    assert!(
        error.contains("Missing extension dependency: webidl"),
        "{error}"
    );
}

#[tokio::test]
async fn web_crypto_works_without_node_extensions() {
    let mut runtime = Tuki::builder()
        .extension(tuki_webidl::init())
        .extension(tuki_crypto::init())
        .build()
        .unwrap();

    execute(
        &mut runtime,
        r#"
        assert(!('Buffer' in globalThis) && !('process' in globalThis), 'node globals');

        const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-384' }, false, [
            'sign',
            'verify',
        ]);
        const data = new Uint8Array([1, 2, 3]);
        const signature = await crypto.subtle.sign('HMAC', key, data);

        assert(signature.byteLength === 48, 'signature length');
        assert(await crypto.subtle.verify('HMAC', key, signature, data), 'verifies');
        assert(crypto.getRandomValues(new Uint8Array(2)).length === 2, 'random values');

        let missing = false;

        try {
            await import('node:crypto');
        } catch {
            missing = true;
        }

        assert(missing, 'node:crypto is not installed');

        let denied = false;

        try {
            await import('tuki:crypto/ops');
        } catch {
            denied = true;
        }

        assert(denied, 'native ops are private');
    "#,
    )
    .await;
}

const ALGORITHMS: &str = "tuki:crypto/algorithms";
const RANDOM: &str = "tuki:crypto/random";
const WEBIDL: &str = "tuki:webidl/conversions";

fn crypto_runtimes() -> Vec<(&'static str, Tuki)> {
    let crypto_only = Tuki::builder()
        .extension(tuki_webidl::init())
        .extension(tuki_crypto::init())
        .build()
        .unwrap();

    vec![
        ("crypto-only", crypto_only),
        ("standard", tuki_runtime::builder().build().unwrap()),
    ]
}

#[tokio::test]
async fn web_crypto_compiles_its_implementation_on_first_use() {
    for (name, mut runtime) in crypto_runtimes() {
        let conversions_loaded = runtime.builtin_declared(WEBIDL);
        execute(
            &mut runtime,
            r#"
            assert(typeof crypto.randomUUID() === 'string', 'randomUUID');
            assert(crypto.subtle instanceof SubtleCrypto, 'subtle');
        "#,
        )
        .await;

        assert!(runtime.builtin_declared("tuki:crypto/interfaces"), "{name}");
        assert!(!runtime.builtin_declared(ALGORITHMS), "{name}");
        assert!(!runtime.builtin_declared(RANDOM), "{name}");
        assert_eq!(
            runtime.builtin_declared(WEBIDL),
            conversions_loaded,
            "{name}"
        );

        execute(
            &mut runtime,
            "assert(crypto.getRandomValues(new Uint8Array(4)).length === 4);",
        )
        .await;

        assert!(runtime.builtin_declared(RANDOM), "{name}");
        assert!(runtime.builtin_declared(WEBIDL), "{name}");
        assert!(!runtime.builtin_declared(ALGORITHMS), "{name}");

        execute(
            &mut runtime,
            r#"
            const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(0));

            assert(hex(digest).startsWith('e3b0c442'), 'digest');
        "#,
        )
        .await;

        assert!(runtime.builtin_declared(ALGORITHMS), "{name}");
    }
}

#[cfg(feature = "node")]
#[tokio::test]
async fn importing_node_crypto_does_not_compile_web_crypto_algorithms() {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    execute(
        &mut runtime,
        r#"
        import nodeCrypto, { webcrypto, subtle } from 'node:crypto';

        assert(webcrypto === globalThis.crypto, 'webcrypto identity');
        assert(subtle === globalThis.crypto.subtle, 'subtle identity');
        assert(nodeCrypto.webcrypto === webcrypto, 'default export identity');
        assert(nodeCrypto.createHash('sha256').update('a').digest('hex').length === 64);
    "#,
    )
    .await;

    assert!(!runtime.builtin_declared(ALGORITHMS));
}

#[tokio::test]
async fn first_calls_keep_exceptions_and_rejections() {
    for (name, mut runtime) in crypto_runtimes() {
        // Every check below is the first call of its kind in a fresh runtime.
        execute(
            &mut runtime,
            r#"
            throwsLike(() => crypto.getRandomValues(), { name: 'TypeError' });

            const invalidReceiver = SubtleCrypto.prototype.digest.call({}, 'SHA-256', ascii(''));

            assert(invalidReceiver instanceof Promise, 'brand check returns a promise');
            await rejectsLike(invalidReceiver, { name: 'TypeError' });

            const missing = crypto.subtle.digest();

            assert(missing instanceof Promise, 'argument count check returns a promise');
            await rejectsLike(missing, { name: 'TypeError' });

            await rejectsLike(crypto.subtle.digest('MD5', ascii('')), {
                name: 'NotSupportedError',
            });
        "#,
        )
        .await;

        assert!(runtime.builtin_declared(ALGORITHMS), "{name}");
    }
}

#[tokio::test]
async fn first_calls_read_dictionaries_in_the_same_order_as_later_calls() {
    for (name, mut runtime) in crypto_runtimes() {
        execute(
            &mut runtime,
            r#"
            const accesses = [];

            function recorded(values) {
                return new Proxy(values, {
                    get(target, key, receiver) {
                        accesses.push(String(key));

                        return Reflect.get(target, key, receiver);
                    },
                });
            }

            const first = crypto.subtle.importKey(
                'raw',
                ascii('key'),
                recorded({ name: 'HMAC', hash: recorded({ name: 'SHA-256' }), length: 24 }),
                true,
                ['sign'],
            );
            const firstAccesses = accesses.splice(0);

            await first;

            const second = crypto.subtle.importKey(
                'raw',
                ascii('key'),
                recorded({ name: 'HMAC', hash: recorded({ name: 'SHA-256' }), length: 24 }),
                true,
                ['sign'],
            );

            await second;

            assert(firstAccesses.length > 0, 'dictionary members were read synchronously');
            equal(firstAccesses.join(), accesses.join());
        "#,
        )
        .await;

        assert!(runtime.builtin_declared(ALGORITHMS), "{name}");
    }
}

#[tokio::test]
async fn lazily_loaded_web_crypto_ignores_intrinsics_mutated_before_first_use() {
    for (name, mut runtime) in crypto_runtimes() {
        execute_with_known_tla_failure(
            &mut runtime,
            r#"
            // Web IDL sequence conversion must use the user-visible array iterator, so
            // it is not replaced here.
            Promise.prototype.then = function () {
                throw new Error('then used');
            };
            Object.freeze = () => {
                throw new Error('freeze used');
            };
            Array.prototype.includes = () => {
                throw new Error('includes used');
            };
            Object.defineProperty(Uint8Array.prototype, 'byteLength', { value: 1024 });
            DOMException.prototype.constructor = null;

            equal(crypto.getRandomValues(new Uint8Array(4)).length, 4);

            const key = await crypto.subtle.generateKey(
                { name: 'HMAC', hash: 'SHA-256' },
                true,
                ['sign'],
            );
            const signature = await crypto.subtle.sign('HMAC', key, ascii('data'));

            equal(signature.byteLength, 32);
        "#,
        )
        .await;

        assert!(runtime.builtin_declared(ALGORITHMS), "{name}");
    }
}
