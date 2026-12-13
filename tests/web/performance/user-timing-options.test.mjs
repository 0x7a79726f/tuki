// META: {"runtimes":["tuki"]}
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('marks read each dictionary member once in Web IDL order', () => {
    const order = [];
    const detail = {
        get value() {
            order.push('clone');
            return 1;
        },
    };
    const mark = new PerformanceMark(
        {
            toString() {
                order.push('name');
                return 'conversion-order';
            },
        },
        {
            get detail() {
                order.push('detail');
                return detail;
            },
            get startTime() {
                order.push('startTime');
                return {
                    valueOf() {
                        order.push('number');
                        return 3;
                    },
                };
            },
        },
    );

    equal(order.join(','), 'name,detail,startTime,number,clone');
    equal(mark.startTime, 3);
    equal(mark.detail.value, 1);
    equal(mark.detail === detail, false);
});

test('mark option conversion errors precede timestamp checks and detail cloning', () => {
    let startReads = 0;
    assertThrows(
        () =>
            performance.mark('throwing-detail', {
                get detail() {
                    throw new Error('detail getter');
                },
                get startTime() {
                    startReads++;
                    return 1;
                },
            }),
        { message: 'detail getter' },
    );
    equal(startReads, 0);

    assertThrows(
        () =>
            performance.mark('negative', {
                detail: () => {},
                startTime: -1,
            }),
        TypeError,
    );
    for (const startTime of [NaN, Infinity, 1n, { valueOf: () => 1n }]) {
        assertThrows(() => new PerformanceMark('invalid-time', { startTime }), TypeError);
    }
    equal(new PerformanceMark('string-time', { startTime: '2' }).startTime, 2);
});

test('measure dictionaries read and convert members before validating combinations', () => {
    const reads = [];
    const measure = performance.measure('measure-conversion', {
        get detail() {
            reads.push('detail');
            return { value: 1 };
        },
        get duration() {
            reads.push('duration');
            return '2';
        },
        get end() {
            reads.push('end');
            return 5;
        },
        get start() {
            reads.push('start');
            return undefined;
        },
    });

    equal(reads.join(','), 'detail,duration,end,start');
    equal(measure.startTime, 3);
    equal(measure.duration, 2);
    equal(measure.detail.value, 1);
});

test('empty and null measure dictionaries permit a separate end mark', () => {
    performance.mark('dictionary-end', { startTime: 7 });
    for (const options of [undefined, null, {}, () => {}]) {
        const measure = performance.measure('empty-options', options, 'dictionary-end');
        equal(measure.startTime, 0);
        equal(measure.duration, 7);
    }
    for (const options of [{ detail: null }, { duration: 2 }, { start: 1, end: 2, duration: 1 }]) {
        assertThrows(() => performance.measure('invalid-combination', options), TypeError);
    }
    assertThrows(
        () => performance.measure('end-conflict', { start: 0 }, 'dictionary-end'),
        TypeError,
    );
});

test('measure union members distinguish numeric timestamps from string mark names', () => {
    performance.mark('2', { startTime: 4 });
    const measure = performance.measure('union', {
        start: {
            [Symbol.toPrimitive](hint) {
                equal(hint, 'string');
                return 2;
            },
        },
        end: 10,
    });

    equal(measure.startTime, 4);
    equal(measure.duration, 6);
    equal(performance.measure('reverse', { start: 8, end: 3 }).duration, -5);
    const error = assertThrows(() =>
        performance.measure('missing-marks', 'missing-start', 'missing-end'),
    );
    equal(error.message.includes('missing-end'), true);
});
