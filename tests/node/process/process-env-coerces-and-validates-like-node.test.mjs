// META: {"runtimes":["tuki"]}
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('process env coerces and validates like node', async () => {
    process.env.OBJECT = {};
    process.env.UNDEFINED = undefined;

    equal(process.env.OBJECT, '[object Object]');
    equal(process.env.UNDEFINED, 'undefined');

    const descriptor = Object.getOwnPropertyDescriptor(process.env, 'OBJECT');

    assert(descriptor.writable && descriptor.enumerable && descriptor.configurable);

    assert(delete process.env.OBJECT, 'delete existing');
    assert(delete process.env.ABSENT, 'delete absent');
    assert(!('OBJECT' in process.env), 'deleted');

    let symbolError;

    try {
        process.env[Symbol('name')] = 1;
    } catch (error) {
        symbolError = error;
    }

    equal(symbolError.name, 'TypeError');

    let accessorError;

    try {
        Object.defineProperty(process.env, 'GETTER', {
            get() {
                return 1;
            },
            enumerable: true,
            configurable: true,
        });
    } catch (error) {
        accessorError = error;
    }

    equal(accessorError.code, 'ERR_INVALID_OBJECT_DEFINE_PROPERTY');

    let readOnlyError;

    try {
        Object.defineProperty(process.env, 'READ_ONLY', { value: 1 });
    } catch (error) {
        readOnlyError = error;
    }

    equal(readOnlyError.code, 'ERR_INVALID_OBJECT_DEFINE_PROPERTY');
});
