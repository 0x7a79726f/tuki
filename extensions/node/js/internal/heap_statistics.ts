// The shape of v8.getHeapStatistics(), shared with worker.getHeapStatistics(), which
// samples another thread's heap.
import { totalmem } from 'node:os';

// LibJS has no fixed heap limit, so the host's total memory stands in for it.
export function heapStatistics(heapTotal: number, heapUsed: number, external: number) {
    const limit = totalmem();

    return {
        total_heap_size: heapTotal,
        total_heap_size_executable: 0,
        total_physical_size: heapTotal,
        total_available_size: limit > heapUsed ? limit - heapUsed : 0,
        used_heap_size: heapUsed,
        heap_size_limit: limit,
        malloced_memory: 0,
        peak_malloced_memory: 0,
        does_zap_garbage: 0,
        number_of_native_contexts: 1,
        number_of_detached_contexts: 0,
        total_global_handles_size: 0,
        used_global_handles_size: 0,
        external_memory: external,
    };
}
