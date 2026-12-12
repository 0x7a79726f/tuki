import { describe, test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

describe('structuredClone errors', () => {
    test('keeps the native error constructors', () => {
        const constructors = [
            Error,
            EvalError,
            RangeError,
            ReferenceError,
            SyntaxError,
            TypeError,
            URIError,
        ];

        for (const Constructor of constructors) {
            const error = new Constructor('message');

            error.extra = 'dropped';

            const copy = structuredClone(error);

            equal(Object.getPrototypeOf(copy), Constructor.prototype);
            equal(copy.name, Constructor.name);
            equal(copy.message, 'message');
            equal(copy.extra, undefined);
            assert(Object.hasOwn(copy, 'message'));
            assert(!Object.getOwnPropertyDescriptor(copy, 'message').enumerable);
        }
    });

    test('uses Error for other names and subclasses', () => {
        class CustomError extends RangeError {}

        const renamed = new TypeError('renamed');

        renamed.name = 'CustomName';

        equal(Object.getPrototypeOf(structuredClone(renamed)), Error.prototype);
        equal(Object.getPrototypeOf(structuredClone(new CustomError('x'))), RangeError.prototype);
        equal(
            Object.getPrototypeOf(structuredClone(new AggregateError([], 'aggregate'))),
            Error.prototype,
        );
    });

    test('omits a message that is missing or an accessor', () => {
        const empty = structuredClone(new Error());
        const accessor = new Error('original');

        Object.defineProperty(accessor, 'message', { get: () => 'getter' });

        assert(!Object.hasOwn(empty, 'message'));
        assert(!Object.hasOwn(structuredClone(accessor), 'message'));
    });

    test('converts a message to a string', () => {
        const error = new Error();

        error.message = 42;

        equal(structuredClone(error).message, '42');
    });

    test('clones the cause as a non-enumerable data property', () => {
        const cause = { detail: [1, 2] };
        const error = new Error('outer', { cause });
        const copy = structuredClone({ error, cause });

        const descriptor = Object.getOwnPropertyDescriptor(copy.error, 'cause');

        equal(descriptor.enumerable, false);
        equal(descriptor.writable, true);
        equal(descriptor.configurable, true);
        equal(copy.error.cause, copy.cause);
        assert(copy.cause !== cause);
        equal(copy.cause.detail[1], 2);
        assert(!Object.hasOwn(structuredClone(new Error('no cause')), 'cause'));
    });

    test('keeps an error that is its own cause', () => {
        const error = new Error('cycle');

        error.cause = error;

        const copy = structuredClone(error);

        equal(copy.cause, copy);
    });

    test('creates DOMException instances with their name and message', () => {
        const copy = structuredClone(new DOMException('missing', 'NotFoundError'));

        assert(copy instanceof DOMException);
        equal(copy.name, 'NotFoundError');
        equal(copy.message, 'missing');
        equal(copy.code, DOMException.NOT_FOUND_ERR);
    });

    test('creates DOMException instances for subclasses', () => {
        class CustomException extends DOMException {}

        const copy = structuredClone(new CustomException('custom', 'AbortError'));

        equal(Object.getPrototypeOf(copy), DOMException.prototype);
        equal(copy.name, 'AbortError');
    });

    test('keeps DOMException references and cycles', () => {
        const exception = new DOMException('shared');
        const copy = structuredClone([exception, exception]);

        equal(copy[0], copy[1]);
    });
});
