import 'tuki:core/stack';
import { DOMException, QuotaExceededError } from 'tuki:core/dom-exception';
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

// LibJS installs its own console in every realm. The console extension owns this global,
// so runtimes without it must not expose one.
primordials.ReflectDeleteProperty(globalThis, 'console');

defineGlobal('queueMicrotask', queueMicrotask);
defineGlobal('DOMException', DOMException);
defineGlobal('QuotaExceededError', QuotaExceededError);
