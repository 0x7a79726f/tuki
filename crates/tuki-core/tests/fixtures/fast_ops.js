function equal(actual, expected) {
    if (!Object.is(actual, expected)) {
        throw new Error(`Expected ${String(expected)}, received ${String(actual)}`);
    }
}

function errorOf(operation, arguments_) {
    try {
        operation(...arguments_);
    } catch (error) {
        return `${error.constructor.name}: ${error.message}`;
    }
    throw new Error('Expected an exception');
}

const numericPairs = [
    [number, regularNumber],
    [signed, regularSigned],
    [unsigned, regularUnsigned],
    [wideSigned, regularWideSigned],
    [wideUnsigned, regularWideUnsigned],
    [size, regularSize],
];

// Warm monomorphic sites before testing guards and integer fallback conversions.
function warm() {
    for (let index = 0; index < 100000; index++) {
        equal(number(index), index);
        equal(signed(index), index);
        equal(unsigned(index), index);
        equal(wideSigned(-index), index === 0 ? 0 : -index);
        equal(wideUnsigned(index), index);
        equal(size(index), index);
        equal(boolean(true), true);
        equal(mixed(0.5, -3, true, -7), -9.5);
        equal(nothing(), undefined);
    }
}
warm();

const numbers = [
    0,
    -0,
    1,
    -1,
    1.75,
    -1.75,
    NaN,
    Infinity,
    -Infinity,
    2147483647,
    2147483648,
    -2147483649,
    4294967295,
    4294967296,
    9007199254740992,
    18446744073709552000,
    -18446744073709552000,
];
for (const [fast, regular] of numericPairs) {
    for (const value of numbers) {
        equal(fast(value), regular(value));
    }
    for (const value of [undefined, null, true, false, '1', {}, [], 1n, Symbol(), () => {}]) {
        equal(errorOf(fast, [value]), errorOf(regular, [value]));
    }
    equal(errorOf(fast, []), errorOf(regular, []));
    equal(fast(2, 'ignored', {}, null, 1, 2), regular(2));
    equal(fast.call(null, 3), regular(3));
    equal(fast.apply(undefined, [4]), regular(4));
    equal(fast.bind({}, 5)(), regular(5));
}
for (const value of [true, false]) {
    equal(boolean(value), regularBoolean(value));
}
for (const value of [undefined, null, 0, 1, 'true', {}, 1n, Symbol()]) {
    equal(errorOf(boolean, [value]), errorOf(regularBoolean, [value]));
}

let coercions = 0;
const poisoned = {
    valueOf() {
        coercions++;
        throw new Error('Must not coerce');
    },
};
errorOf(number, [poisoned]);
equal(coercions, 0);
equal(nothing(1, 2, 3, 4, 5), undefined);
equal(mixed(2.5, 4, true, -8), -1.5);
equal(mixed(2.5, 4, false, -8), 6.5);
equal(mixed(NaN, 4, true, -8), NaN);
equal(errorOf(mixed, [1, 2, 3, 4]), 'TypeError: Expected a boolean, received number');

// Function identities and receiver changes must not bypass callee guards.
function invoke(operation, value) {
    return operation(value);
}
for (let index = 0; index < 10000; index++) {
    equal(invoke(signed, index), index);
}
equal(
    invoke((value) => value + 7, 3),
    10,
);
equal(invoke(number, -0), -0);
equal(number.name, 'number');
equal(number.length, 1);

function guardedNumber(value) {
    return number(value);
}
function guardedSigned(value) {
    return signed(value);
}
function guardedBoolean(value) {
    return boolean(value);
}
function guardedMixed(value) {
    return mixed(1.5, 2, value, 7);
}
for (let index = 0; index < 100000; index++) {
    equal(guardedNumber(index), index);
    equal(guardedSigned(index), index);
    equal(guardedBoolean(true), true);
    equal(guardedMixed(true), 10.5);
}
equal(guardedNumber(-0), -0);
equal(guardedNumber(NaN), NaN);
equal(guardedSigned(1.75), 1);
equal(guardedSigned(Infinity), 2147483647);
equal(errorOf(guardedNumber, ['wrong']), errorOf(regularNumber, ['wrong']));
equal(errorOf(guardedSigned, []), errorOf(regularSigned, []));
equal(errorOf(guardedBoolean, [1]), errorOf(regularBoolean, [1]));
equal(errorOf(guardedMixed, [0]), 'TypeError: Expected a boolean, received number');

equal(Object.getPrototypeOf(number), Object.getPrototypeOf(regularNumber));
for (const property of ['length', 'name']) {
    const fastDescriptor = Object.getOwnPropertyDescriptor(number, property);
    const regularDescriptor = Object.getOwnPropertyDescriptor(regularNumber, property);
    equal(fastDescriptor.writable, regularDescriptor.writable);
    equal(fastDescriptor.enumerable, regularDescriptor.enumerable);
    equal(fastDescriptor.configurable, regularDescriptor.configurable);
}
equal(
    errorOf(() => new number(1), []),
    errorOf(() => new regularNumber(1), []).replace('regularNumber', 'number'),
);

function guardedCount(value, flag) {
    return counted(value, flag);
}
for (let index = 0; index < 100000; index++) {
    equal(guardedCount(index, true), index);
    equal(countedVoid(), undefined);
}
equal(takeCallCount(), 200000);
errorOf(guardedCount, [1, 'wrong']);
equal(takeCallCount(), 0);
equal(guardedCount(1.75, false), -1);
equal(takeCallCount(), 1);

function forwarded(value) {
    return number.call(null, value);
}
function extraArguments(value) {
    return number(value, 1, 2, 3, 4, 5, 6);
}
for (let index = 0; index < 100000; index++) {
    equal(forwarded(index), index);
    equal(extraArguments(index), index);
}
equal(forwarded(-0), -0);
equal(extraArguments(NaN), NaN);
equal(errorOf(forwarded, ['wrong']), errorOf(regularNumber, ['wrong']));
equal(errorOf(extraArguments, [null]), errorOf(regularNumber, [null]));
