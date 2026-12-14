import tracing from 'node:trace_events';
import { createRequire } from 'node:module';
import { test, assertStrictEquals as equal, assertThrows } from '../../harness/mod.mjs';

test('trace category accounting and overlapping owners', () => {
    equal(createRequire(import.meta.url)('trace_events'), tracing);
    equal(tracing.getEnabledCategories(), undefined);
    const first = tracing.createTracing({ categories: ['tuki.z', 'tuki.a', 'tuki.a'] });
    const second = tracing.createTracing({ categories: ['tuki.a', 'tuki.b'] });
    equal(first.categories, 'tuki.z,tuki.a,tuki.a');
    equal(first.enabled, false);
    try {
        first.enable();
        first.enable();
        equal(first.enabled, true);
        equal(tracing.getEnabledCategories(), 'tuki.a,tuki.z');
        second.enable();
        equal(tracing.getEnabledCategories(), 'tuki.a,tuki.b,tuki.z');
        first.disable();
        first.disable();
        equal(first.enabled, false);
        equal(tracing.getEnabledCategories(), 'tuki.a,tuki.b');
    } finally {
        first.disable();
        second.disable();
    }
    equal(tracing.getEnabledCategories(), undefined);
    assertThrows(() => tracing.createTracing({ categories: [] }), {
        code: 'ERR_TRACE_EVENTS_CATEGORY_REQUIRED',
    });
    assertThrows(() => tracing.createTracing({ categories: [1] }), {
        code: 'ERR_INVALID_ARG_TYPE',
    });
});
