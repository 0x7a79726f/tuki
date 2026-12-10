import console from 'node:console'
import {
    setTimeout,
    clearTimeout,
} from 'tuki:core/timers';

Object.defineProperty(globalThis, 'console', {
    value: console,
    writable: false,
    enumerable: true,
    configurable: false,
});

Object.defineProperties(globalThis, {
    setTimeout: {
        value: setTimeout,
        writable: true,
        configurable: true,
    },
    clearTimeout: {
        value: clearTimeout,
        writable: true,
        configurable: true,
    },
});