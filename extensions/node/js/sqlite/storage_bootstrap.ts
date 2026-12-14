import { primordials } from 'tuki:core/primordials';
import { lazyModule } from 'tuki:core/lazy';
import { processConfig } from 'tuki:node/ops';

const { ObjectDefineProperty, StringPrototypeStartsWith, StringPrototypeSlice, DOMException } =
    primordials;
const args = processConfig().execArgv;
const load = lazyModule<typeof import('tuki:node-sqlite/storage')>('tuki:node-sqlite/storage');
let path: string | undefined;
for (let i = 0; i < args.length; i++) {
    if (StringPrototypeStartsWith(args[i], '--localstorage-file='))
        path = StringPrototypeSlice(args[i], '--localstorage-file='.length);
    else if (args[i] === '--localstorage-file' && i + 1 < args.length) path = args[++i];
}
// Keep lazy storage access out of ordinary global enumeration. Reading the
// unconfigured localStorage getter intentionally throws, but enumerating the
// global object must not force that getter or initialize a database.
function install(name: string, factory: () => unknown): void {
    let initialized = false;
    let value: unknown;
    ObjectDefineProperty(globalThis, name, {
        configurable: true,
        enumerable: false,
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
install('Storage', () => load().Storage);
install('sessionStorage', () => load().createStorage(':memory:'));
install(
    'localStorage',
    () => {
        if (path === undefined || path === '') {
            throw new DOMException('localStorage requires --localstorage-file', 'SecurityError');
        }
        return load().createStorage(path);
    },
);
