// Lazy getters for the tests. Each target module is loaded on the first call.
import { lazyModule } from 'tuki:core/lazy';

type Target = typeof import('tuki:deferred/target');

export const target = lazyModule<Target>('tuki:deferred/target');
export const probePrivate = lazyModule('tuki:probe/private');
export const failing = lazyModule('tuki:deferred/failing');
export const asyncParent = lazyModule('tuki:deferred/async-parent');
export const reentrant = lazyModule('tuki:deferred/reentrant');
export const cycleA = lazyModule('tuki:deferred/cycle-a');
export const cycleC = lazyModule('tuki:deferred/cycle-c');

export function load(specifier: unknown): () => object {
    return lazyModule(specifier as string);
}
