import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';
import { workerScopePort } from 'tuki:workers/ops';

const { ObjectDefineProperty } = primordials;
const load = lazyModule<typeof import('tuki:workers/interfaces')>('tuki:workers/interfaces');
for (const name of [
    'Worker',
    'MessageChannel',
    'MessagePort',
    'BroadcastChannel',
    'MessageEvent',
    'ErrorEvent',
] as const) {
    let initialized = false;
    let value: unknown;
    ObjectDefineProperty(globalThis, name, {
        configurable: true,
        enumerable: false,
        get() {
            if (!initialized) {
                value = load()[name];
                initialized = true;
            }
            return value;
        },
        set(replacement) {
            value = replacement;
            initialized = true;
        },
    });
}
const loadLocks = lazyModule<typeof import('tuki:workers/locks')>('tuki:workers/locks');
for (const name of ['Lock', 'LockManager'] as const) {
    let initialized = false;
    let value: unknown;
    ObjectDefineProperty(globalThis, name, {
        configurable: true,
        enumerable: false,
        get() {
            if (!initialized) {
                value = loadLocks()[name];
                initialized = true;
            }
            return value;
        },
        set(replacement) {
            value = replacement;
            initialized = true;
        },
    });
}
// The node extension replaces navigator with its own richer interface when enabled.
ObjectDefineProperty(globalThis, 'navigator', {
    configurable: true,
    enumerable: true,
    get() {
        return workerNavigator;
    },
});
const workerNavigator = {
    get locks() {
        return loadLocks().locks;
    },
};
const parent = workerScopePort();
if (parent !== undefined) load().installWorkerGlobal(parent);
