import { queueMicrotask } from 'tuki:core/microtasks';
import { primordials } from 'tuki:core/primordials';

export function defineGlobal(name, value) {
    primordials.ObjectDefineProperty(globalThis, name, {
        value,
        writable: true,
        enumerable: false,
        configurable: true,
    });
}

defineGlobal('queueMicrotask', queueMicrotask);
