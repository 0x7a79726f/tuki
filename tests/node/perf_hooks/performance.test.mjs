import perf, { performance as clock, PerformanceObserver, PerformanceMark } from 'node:perf_hooks';
import { test, assert, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('monotonic clock and shared global', () => {
    equal(perf.performance, performance);
    equal(clock, performance);
    const start = performance.now();
    assert(start >= 0);
    assert(performance.now() >= start);
    assert(Math.abs(performance.timeOrigin + performance.now() - Date.now()) < 1000);
});

test('marks, measures, details and timeline', () => {
    performance.clearMarks();
    performance.clearMeasures();
    const detail = { x: 1 };
    const mark = performance.mark('a', { startTime: 2, detail });
    equal(mark instanceof PerformanceMark, true);
    detail.x = 2;
    equal(mark.detail.x, 1);
    performance.mark('b', { startTime: 7 });
    const measure = performance.measure('elapsed', 'a', 'b');
    equal(measure.startTime, 2);
    equal(measure.duration, 5);
    equal(performance.getEntriesByType('mark').length, 2);
    equal(performance.getEntriesByName('elapsed')[0], measure);
    performance.clearMarks('a');
    equal(performance.getEntriesByName('a').length, 0);
    assertThrows(() => performance.measure('missing', 'a'), { name: 'SyntaxError' });
});

test('mark options reject primitives and accept null or absent dictionaries', () => {
    for (const options of [1, NaN, Infinity, 'options', false, 1n, Symbol('options')]) {
        assertThrows(() => new PerformanceMark('invalid-options', options), TypeError);
        assertThrows(() => performance.mark('invalid-options', options), TypeError);
    }
    equal(performance.getEntriesByName('invalid-options').length, 0);
    equal(new PerformanceMark('null-options', null).detail, null);
    equal(new PerformanceMark('absent-options').detail, null);
});

test('observer batches marks and disconnects', async () => {
    const result = await new Promise((resolve) => {
        const observer = new PerformanceObserver((list, self) => {
            self.disconnect();
            resolve(list.getEntriesByType('mark'));
        });
        observer.observe({ entryTypes: ['mark'] });
        performance.mark('one');
        performance.mark('two');
    });
    equal(result.length, 2);
    equal(result[0].name, 'one');
    equal(result[1].name, 'two');
});
