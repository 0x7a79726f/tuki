import console from 'node:console'

Object.defineProperty(globalThis, 'console', {
    value: console,
    writable: false,
    enumerable: true,
    configurable: false,
});