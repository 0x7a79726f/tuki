import { primordials } from 'tuki:core/primordials';
import { lazyModule } from 'tuki:core/lazy';
import { processConfig } from 'tuki:node/ops';

const { ObjectDefineProperty, StringPrototypeStartsWith, StringPrototypeSlice, ArrayPrototypeIncludes, DOMException } = primordials;
const args = processConfig().execArgv;
const disabled = ArrayPrototypeIncludes(args, '--no-experimental-webstorage');
const load = lazyModule<typeof import('tuki:node-sqlite/storage')>('tuki:node-sqlite/storage');
let path: string | undefined;
for (let i = 0; i < args.length; i++) {
    if (StringPrototypeStartsWith(args[i], '--localstorage-file=')) path = StringPrototypeSlice(args[i], '--localstorage-file='.length);
    else if (args[i] === '--localstorage-file' && i + 1 < args.length) path = args[++i];
}
function install(name: string, factory: () => unknown, enumerable: boolean): void {
    let initialized = false;
    let value: unknown;
    ObjectDefineProperty(globalThis, name, {
        configurable: true,
        enumerable,
        get() {
            if (!initialized) {
                value = factory();
                initialized = true;
            }
            return value;
        },
        set(replacement) {
            initialized = true;
            value = replacement;
        },
    });
}
if (!disabled) {
    install('Storage', () => load().Storage, false);
    install('sessionStorage', () => load().createStorage(':memory:'), true);
    install('localStorage', () => {
        if (path === undefined || path === '') {
            throw new DOMException('localStorage requires --localstorage-file', 'SecurityError');
        }
        return load().createStorage(path);
    }, true);
}
