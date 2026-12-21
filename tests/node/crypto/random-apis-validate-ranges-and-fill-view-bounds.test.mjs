// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';
import { throwsLike, rejectsLike, ascii, hex } from '../../web/crypto/helpers.mjs';
import {
    getRandomValues,
    randomBytes,
    randomFill,
    randomFillSync,
    randomInt,
    randomUUID,
    randomUUIDv7,
} from 'node:crypto';

test('random apis validate ranges and fill view bounds', async () => {
    const bytes = randomBytes(32);

    assert(Buffer.isBuffer(bytes), 'randomBytes() returns a Buffer');
    equal(bytes.length, 32);
    equal(randomBytes(0).length, 0);
    throwsLike(() => randomBytes(-1), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => randomBytes('1'), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => randomBytes(1, 'x'), { code: 'ERR_INVALID_ARG_TYPE' });

    const asyncBytes = await new Promise((resolve, reject) => {
        randomBytes(64 * 1024, (error, value) => {
            if (error) {
                reject(error);
            } else {
                resolve(value);
            }
        });
    });

    equal(asyncBytes.length, 64 * 1024);

    const backing = new Uint8Array(16);
    const view = new Uint8Array(backing.buffer, 4, 8);

    randomFillSync(view, 2, 4);

    for (const index of [0, 1, 2, 3, 4, 5, 14, 15]) {
        equal(backing[index], 0);
    }

    const words = new Uint32Array(4);

    throwsLike(() => randomFillSync(words, 5), { code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => randomFillSync(words, 1, 4), { code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => randomFillSync('x'), { code: 'ERR_INVALID_ARG_TYPE' });
    equal(randomFillSync(words, 4), words);

    const filled = await new Promise((resolve, reject) => {
        randomFill(new ArrayBuffer(8), 2, (error, value) => {
            if (error) {
                reject(error);
            } else {
                resolve(value);
            }
        });
    });

    equal(filled.byteLength, 8);
    throwsLike(() => randomFill(new Uint8Array(1)), { code: 'ERR_INVALID_ARG_TYPE' });

    for (let index = 0; index < 200; index++) {
        const value = randomInt(-3, 4);

        assert(Number.isInteger(value) && value >= -3 && value < 4, `randomInt ${value}`);
    }

    equal(randomInt(1), 0);
    throwsLike(() => randomInt(1, 1), { code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => randomInt(0, 2 ** 48), { code: 'ERR_OUT_OF_RANGE' });
    throwsLike(() => randomInt(0.5), { code: 'ERR_INVALID_ARG_TYPE' });

    const order = [];

    randomInt(10, (error, value) => {
        order.push(`callback:${error}:${typeof value}`);
    });
    order.push('sync');
    await null;
    await new Promise((resolve) => process.nextTick(resolve));
    equal(order.join(','), 'sync,callback:undefined:number');

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    assert(uuid.test(randomUUID()), 'UUID format');
    assert(uuid.test(randomUUID({ disableEntropyCache: true })), 'UUID option');
    throwsLike(() => randomUUID(1), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => randomUUID({ disableEntropyCache: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });

    const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const version7 = randomUUIDv7();

    assert(uuidV7.test(version7), 'UUIDv7 format');
    assert(uuidV7.test(randomUUIDv7({ disableEntropyCache: true })), 'UUIDv7 option');

    const timestamp = parseInt(version7.slice(0, 8) + version7.slice(9, 13), 16);
    const batch = new Set([version7]);

    assert(Math.abs(timestamp - Date.now()) < 5000, 'UUIDv7 timestamp');

    for (let index = 0; index < 200; index++) {
        const value = randomUUIDv7();

        assert(uuidV7.test(value), 'UUIDv7 batch format');
        assert(!batch.has(value), 'UUIDv7 batch uniqueness');
        batch.add(value);
    }

    const species = Object.getOwnPropertyDescriptor(Uint8Array, Symbol.species);
    const constructor = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'constructor');
    let guardedDefault;
    let guardedFresh;

    try {
        Object.defineProperty(Uint8Array, Symbol.species, {
            configurable: true,
            get() {
                throw new Error('unexpected species lookup');
            },
        });
        Object.defineProperty(Uint8Array.prototype, 'constructor', {
            configurable: true,
            get() {
                throw new Error('unexpected constructor lookup');
            },
        });
        guardedDefault = randomUUIDv7();
        guardedFresh = randomUUIDv7({ disableEntropyCache: true });
    } finally {
        if (species === undefined) delete Uint8Array[Symbol.species];
        else Object.defineProperty(Uint8Array, Symbol.species, species);
        if (constructor === undefined) delete Uint8Array.prototype.constructor;
        else Object.defineProperty(Uint8Array.prototype, 'constructor', constructor);
    }

    assert(uuidV7.test(guardedDefault), 'UUIDv7 ignores typed array species');
    assert(uuidV7.test(guardedFresh), 'UUIDv7 ignores modified constructor');

    throwsLike(() => randomUUIDv7(1), { code: 'ERR_INVALID_ARG_TYPE' });
    throwsLike(() => randomUUIDv7({ disableEntropyCache: 1 }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });

    const array = new Int32Array(4);

    equal(getRandomValues(array), array);
    equal(getRandomValues.call(undefined, new Uint8Array(1)).length, 1);
});
