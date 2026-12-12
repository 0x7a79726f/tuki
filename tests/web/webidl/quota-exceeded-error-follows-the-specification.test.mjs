// META: {"runtimes":["tuki"]}
import {
    describe,
    test,
    assert,
    assertEquals,
    assertStrictEquals as equal,
    assertThrows,
} from '../../harness/mod.mjs';

describe('QuotaExceededError', () => {
    test('is a global interface derived from DOMException', () => {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'QuotaExceededError');

        assertEquals(descriptor, {
            value: QuotaExceededError,
            writable: true,
            enumerable: false,
            configurable: true,
        });
        equal(Object.getPrototypeOf(QuotaExceededError), DOMException);
        equal(Object.getPrototypeOf(QuotaExceededError.prototype), DOMException.prototype);
        equal(QuotaExceededError.length, 0);
        equal(QuotaExceededError.name, 'QuotaExceededError');
        equal(
            Object.prototype.toString.call(QuotaExceededError.prototype),
            '[object QuotaExceededError]',
        );
    });

    test('defines enumerable quota and requested accessors', () => {
        for (const name of ['quota', 'requested']) {
            const descriptor = Object.getOwnPropertyDescriptor(QuotaExceededError.prototype, name);

            equal(typeof descriptor.get, 'function');
            equal(descriptor.set, undefined);
            equal(descriptor.enumerable, true);
            equal(descriptor.configurable, true);
            assertThrows(
                () => descriptor.get.call(new DOMException('', 'QuotaExceededError')),
                TypeError,
            );
            assertThrows(() => descriptor.get.call({}), TypeError);
        }
    });

    test('defaults to a null quota and requested amount', () => {
        const error = new QuotaExceededError();

        assert(error instanceof QuotaExceededError);
        assert(error instanceof DOMException);
        assert(Error.isError(error));
        equal(error.name, 'QuotaExceededError');
        equal(error.message, '');
        equal(error.code, 22);
        equal(error.quota, null);
        equal(error.requested, null);
        equal(Object.prototype.toString.call(error), '[object QuotaExceededError]');
        assertEquals(Object.keys(error), []);
    });

    test('stores the quota and requested amount', () => {
        const error = new QuotaExceededError('Too large', { quota: 10.5, requested: 12 });

        equal(error.message, 'Too large');
        equal(error.quota, 10.5);
        equal(error.requested, 12);
        equal(new QuotaExceededError('', { requested: 3 }).quota, null);
        equal(new QuotaExceededError('', null).requested, null);
        equal(new QuotaExceededError('', { quota: 0, requested: 0 }).requested, 0);
    });

    test('rejects invalid amounts with RangeError', () => {
        assertThrows(() => new QuotaExceededError('', { quota: -1 }), RangeError);
        assertThrows(() => new QuotaExceededError('', { requested: -0.5 }), RangeError);
        assertThrows(() => new QuotaExceededError('', { quota: 2, requested: 1 }), RangeError);
    });

    test('converts options as a Web IDL dictionary of doubles', () => {
        assertThrows(() => new QuotaExceededError('', 1), TypeError);
        assertThrows(() => new QuotaExceededError('', { quota: NaN }), TypeError);
        assertThrows(() => new QuotaExceededError('', { requested: Infinity }), TypeError);
        assertThrows(() => new QuotaExceededError('', { quota: 1n }), TypeError);
        assertThrows(() => new QuotaExceededError(Symbol()), TypeError);
        equal(new QuotaExceededError('', { quota: '7' }).quota, 7);
        equal(new QuotaExceededError('', () => {}).quota, null);
    });

    test('converts the message before reading options in member order', () => {
        const log = [];
        const message = {
            toString() {
                log.push('message');

                return 'converted';
            },
        };
        const options = {
            get requested() {
                log.push('requested');

                return 2;
            },
            get quota() {
                log.push('quota');

                return 1;
            },
        };
        const error = new QuotaExceededError(message, options);

        assertEquals(log, ['message', 'quota', 'requested']);
        equal(error.message, 'converted');
    });

    test('is thrown by crypto.getRandomValues without amounts', () => {
        const error = assertThrows(
            () => crypto.getRandomValues(new Uint8Array(65537)),
            QuotaExceededError,
        );

        equal(error.name, 'QuotaExceededError');
        equal(error.code, 22);
        equal(error.quota, null);
        equal(error.requested, null);
    });

    test('keeps the legacy DOMException name and code', () => {
        const error = new DOMException('', 'QuotaExceededError');

        equal(error.code, 22);
        assert(!(error instanceof QuotaExceededError));
        equal(new DOMException('', 'InUseAttributeError').code, 10);
    });
});
