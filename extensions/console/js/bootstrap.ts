import console from 'node:console';
import { primordials } from 'tuki:core/primordials';

primordials.ObjectDefineProperty(globalThis, 'console', {
    value: console,
    writable: false,
    enumerable: true,
    configurable: false,
});
