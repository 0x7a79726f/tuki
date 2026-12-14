const addon = require('./addon.node');
function check(condition, message) {
    if (!condition) throw new Error(message);
}
check(addon.add(20, 22) === 42, 'numeric native callback');
check(require('./addon.node') === addon, 'require cache');
check(addon.callJs(() => addon.add(3, 4)) === 7, 'nested JS/native callbacks');
check(addon.scopes(), 'closed handle invalidation');
let thrown;
try {
    addon.add(1);
} catch (error) {
    thrown = error;
}
check(thrown instanceof TypeError && thrown.message === 'Expected two numbers', 'native exception');
const original = new Error('JS exception');
try {
    addon.callJs(() => {
        throw original;
    });
    throw new Error('missing exception');
} catch (error) {
    check(error === original, 'JS exception identity');
}
const moduleObject = { exports: {} };
process.dlopen(moduleObject, __dirname + '/addon.node');
check(moduleObject.exports.add(1, 2) === 3, 'process.dlopen');
check(addon.escaped() === 'escaped', 'escapable scope');
const object = {};
check(addon.referenceRoundtrip(object) === object, 'reference identity');
const buffer = addon.makeBuffer();
check(Buffer.isBuffer(buffer) && buffer.join(',') === '1,2,3,4', 'native Buffer backing store');
const view = addon.makeView();
check(
    view instanceof Uint8Array && view.byteOffset === 2 && view.length === 3 && view[0] === 42,
    'typed array offset and native write',
);
check(addon.makeBigInt() === (1n << 64n) + 1n, 'BigInt words');
const instance = new addon.NativeClass(42);
check(instance instanceof addon.NativeClass && instance.get() === 42, 'native class');
async function runAsync() {
    const { AsyncLocalStorage } = require('node:async_hooks');
    const storage = new AsyncLocalStorage();
    let completionContext;
    await storage.run('created', () =>
        addon.asyncRoundtrip(
            () => {},
            undefined,
            () => storage.enterWith('queued'),
            () => {
                completionContext = storage.getStore();
            },
        ),
    );
    check(completionContext === 'created', 'async completion uses its creation context');
    check(storage.getStore() === undefined, 'async completion restores the caller context');

    let called = 0;
    let notify;
    const notification = new Promise((resolve) => {
        notify = resolve;
    });
    const result = await addon.asyncRoundtrip(() => {
        called++;
        notify();
    });
    check(result === 42, 'native async completion');
    // The worker's thread-safe callback and completion may arrive in either order.
    await notification;
    check(called === 1, 'thread-safe function callback');
    let coerced = 0;
    const resourceName = {
        toString() {
            coerced++;
            return 'nativeSmoke';
        },
    };
    check((await addon.asyncRoundtrip(() => {}, resourceName)) === 42, 'coercible async work name');
    check(coerced === 1, 'async work name coerced exactly once');
    const results = await Promise.all(Array.from({ length: 10 }, () => addon.asyncRoundtrip()));
    check(
        results.every((value) => value === 42),
        'concurrent native async work',
    );
    const fatal = new Error('reported by native code');
    const reported = new Promise((resolve) => process.once('uncaughtException', resolve));
    addon.fatalException(fatal);
    check((await reported) === fatal, 'napi_fatal_exception emits uncaughtException');
    console.log('Node-API smoke passed');
}
runAsync().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
