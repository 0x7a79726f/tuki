import v8, * as namespace from 'node:v8';
import { createRequire } from 'node:module';
import { test, assert, assertStrictEquals as equal, assertEquals } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

function errorOf(callback) {
    try {
        callback();
    } catch (error) {
        return error;
    }
    throw new Error('Expected the callback to throw');
}

test('node:v8 loads through every specifier and module system', () => {
    equal(require('v8'), v8);
    equal(require('node:v8'), v8);
    equal(namespace.default, v8);
    equal(namespace.getHeapStatistics, v8.getHeapStatistics);

    for (const name of [
        'cachedDataVersionTag',
        'getHeapStatistics',
        'getHeapSpaceStatistics',
        'getHeapCodeStatistics',
        'setFlagsFromString',
        'setHeapSnapshotNearHeapLimit',
        'isStringOneByteRepresentation',
        'serialize',
        'deserialize',
        'writeHeapSnapshot',
        'Serializer',
        'Deserializer',
    ]) {
        equal(typeof v8[name], 'function', name);
    }
});

test('heap statistics have the fields Node reports', () => {
    const statistics = v8.getHeapStatistics();

    assertEquals(Object.keys(statistics), [
        'total_heap_size',
        'total_heap_size_executable',
        'total_physical_size',
        'total_available_size',
        'used_heap_size',
        'heap_size_limit',
        'malloced_memory',
        'peak_malloced_memory',
        'does_zap_garbage',
        'number_of_native_contexts',
        'number_of_detached_contexts',
        'total_global_handles_size',
        'used_global_handles_size',
        'external_memory',
    ]);
    for (const value of Object.values(statistics)) equal(typeof value, 'number');
    assert(statistics.total_heap_size > 0);
    assert(statistics.used_heap_size > 0);
    assert(statistics.used_heap_size <= statistics.total_heap_size);
    assert(statistics.heap_size_limit > 0);
    assert(statistics.heap_size_limit >= statistics.used_heap_size);
    assert(Array.isArray(v8.getHeapSpaceStatistics()));
    assertEquals(Object.keys(v8.getHeapCodeStatistics()), [
        'code_and_metadata_size',
        'bytecode_and_metadata_size',
        'external_script_source_size',
        'cpu_profiler_metadata_size',
    ]);

    const tag = v8.cachedDataVersionTag();
    equal(tag, v8.cachedDataVersionTag());
    assert(Number.isInteger(tag) && tag >= 0 && tag <= 0xffffffff);
});

test('v8 helpers validate their arguments like Node', () => {
    v8.setFlagsFromString('--no-such-flag-for-tests');
    v8.setHeapSnapshotNearHeapLimit(1);

    equal(errorOf(() => v8.setFlagsFromString(1)).code, 'ERR_INVALID_ARG_TYPE');
    equal(errorOf(() => v8.setHeapSnapshotNearHeapLimit(0)).code, 'ERR_OUT_OF_RANGE');
    equal(errorOf(() => v8.isStringOneByteRepresentation(1)).code, 'ERR_INVALID_ARG_TYPE');

    equal(v8.isStringOneByteRepresentation('café'), true);
    equal(v8.isStringOneByteRepresentation('ā'), false);
});
