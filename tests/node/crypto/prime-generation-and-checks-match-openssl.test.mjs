import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike } from '../../web/crypto/helpers.mjs';
import { checkPrime, checkPrimeSync, generatePrime, generatePrimeSync } from 'node:crypto';

function toBigInt(buffer) {
    return BigInt(`0x${Buffer.from(buffer).toString('hex')}`);
}

// Node prefixes OpenSSL's reason with its error code. Tuki reports only the reason.
function throwsOpenSslReason(operation, reason) {
    try {
        operation();
    } catch (error) {
        equal(error.name, 'Error');
        assert(error.message.endsWith(reason), `${error.message} ends with ${reason}`);

        return;
    }

    throw new Error('Expected an exception');
}

function generateAsync(size, options) {
    return new Promise((resolve, reject) => {
        generatePrime(size, options, (error, prime) => (error ? reject(error) : resolve(prime)));
    });
}

function checkAsync(candidate, options) {
    return new Promise((resolve, reject) => {
        checkPrime(candidate, options, (error, result) =>
            error ? reject(error) : resolve(result),
        );
    });
}

test('checkPrime classifies primes and composites', async () => {
    const mersenne127 = 2n ** 127n - 1n;

    for (const value of [2n, 3n, 97n, 65537n, mersenne127]) {
        assert(checkPrimeSync(value), `${value} is prime`);
    }

    for (const value of [0n, 1n, 4n, 561n, 3215031751n, mersenne127 * 3n]) {
        assert(!checkPrimeSync(value), `${value} is composite`);
    }

    equal(checkPrimeSync(new Uint8Array([0, 7])), true);
    equal(checkPrimeSync(new Uint8Array(0)), false);
    equal(checkPrimeSync(new Uint8Array([0x01, 0x01]).buffer, { checks: 3 }), true);
    equal(await checkAsync(65537n, {}), true);
    equal(await checkAsync(65535n, { checks: 10 }), false);

    throwsLike(() => checkPrimeSync(7), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => checkPrimeSync(-1n), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => checkPrimeSync(7n, null), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => checkPrimeSync(7n, { checks: -1 }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
    });
    throwsLike(() => checkPrime(7n), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
});

test('generatePrime returns primes of the requested size', async () => {
    const prime = generatePrimeSync(64);

    assert(prime instanceof ArrayBuffer, 'returns an ArrayBuffer');
    equal(prime.byteLength, 8);
    equal(toBigInt(prime) >> 62n, 3n);
    assert(checkPrimeSync(prime), 'generated value is prime');

    const small = generatePrimeSync(2, { bigint: true });
    equal(small, 3n);
    equal(generatePrimeSync(3, { safe: true, bigint: true }), 7n);

    const safe = generatePrimeSync(32, { safe: true, bigint: true });
    equal(typeof safe, 'bigint');
    assert(checkPrimeSync(safe) && checkPrimeSync((safe - 1n) / 2n), 'safe prime');

    const asyncPrime = await generateAsync(128, { bigint: true });
    equal(asyncPrime >> 126n, 3n);
    assert(checkPrimeSync(asyncPrime), 'async value is prime');

    const callbackOnly = await new Promise((resolve, reject) => {
        generatePrime(16, (error, value) => (error ? reject(error) : resolve(value)));
    });
    assert(callbackOnly instanceof ArrayBuffer, 'callback without options');
});

test('generatePrime honors add and rem', () => {
    const congruent = generatePrimeSync(8, { add: 12n, rem: 11n, bigint: true });
    equal(congruent % 12n, 11n);

    const defaultRemainder = generatePrimeSync(16, {
        add: new Uint8Array([0, 12]),
        bigint: true,
    });
    equal(defaultRemainder % 12n, 1n);

    throwsLike(() => generatePrimeSync(8, { add: 300n }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
        message: 'invalid options.add',
    });
    throwsLike(() => generatePrimeSync(8, { add: 12n, rem: 12n }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
        message: 'invalid options.rem',
    });
    throwsOpenSslReason(() => generatePrimeSync(8, { add: 0n }), 'div by zero');
});

test('generatePrime validates its arguments', async () => {
    throwsLike(() => generatePrimeSync(0), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => generatePrimeSync(1.5), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE' });
    throwsOpenSslReason(() => generatePrimeSync(1), 'bits too small');
    throwsOpenSslReason(() => generatePrimeSync(4, { safe: true }), 'bits too small');
    throwsLike(() => generatePrimeSync(8, null), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => generatePrimeSync(8, { safe: 1 }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => generatePrimeSync(8, { add: 'x' }), {
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
    });
    throwsLike(() => generatePrimeSync(8, { add: -1n }), {
        name: 'RangeError',
        code: 'ERR_OUT_OF_RANGE',
    });
    throwsLike(() => generatePrime(8), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });

    const error = await generateAsync(1, {}).then(
        () => null,
        (rejection) => rejection,
    );
    assert(error?.message.endsWith('bits too small'), 'async generation error');

    equal(generatePrime.length, 3);
    equal(generatePrimeSync.length, 1);
    equal(checkPrime.length, 1);
    equal(checkPrimeSync.length, 1);
});
