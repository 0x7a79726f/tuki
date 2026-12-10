import { TextEncoder, TextDecoder, atob, btoa } from 'tuki:core/encoding';
import console from 'node:console';
import * as timers from 'tuki:core/timers';
import { queueMicrotask } from 'tuki:core/microtasks';

function defineGlobal(name, value) {
    Object.defineProperty(globalThis, name, {
        value,
        writable: true,
        enumerable: false,
        configurable: true,
    });
}

Object.defineProperty(globalThis, 'console', {
    value: console,
    writable: false,
    enumerable: true,
    configurable: false,
});

defineGlobal('setTimeout', timers.setTimeout);
defineGlobal('clearTimeout', timers.clearTimeout);

defineGlobal('setInterval', timers.setInterval);
defineGlobal('clearInterval', timers.clearInterval);

defineGlobal('setImmediate', timers.setImmediate);
defineGlobal('clearImmediate', timers.clearImmediate);

defineGlobal('queueMicrotask', queueMicrotask);

defineGlobal('TextEncoder', TextEncoder);
defineGlobal('TextDecoder', TextDecoder);
defineGlobal('atob', atob);
defineGlobal('btoa', btoa);
