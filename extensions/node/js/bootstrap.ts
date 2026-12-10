import { commonjsBuiltin } from 'tuki:core/ops';
import { primordials } from 'tuki:core/primordials';

const { ObjectDefineProperty } = primordials;

// Node defines these globals as accessors. Assignment replaces the value but keeps the
// accessor. The modules load on first access so unused globals cost nothing at startup.
function defineLazyGlobal(name: string, load: () => unknown): void {
    let loaded = false;
    let value: unknown;

    ObjectDefineProperty(globalThis, name, {
        get: {
            get() {
                if (!loaded) {
                    value = load();
                    loaded = true;
                }

                return value;
            },
        }.get,
        set: {
            set(replacement: unknown) {
                value = replacement;
                loaded = true;
            },
        }.set,
        enumerable: false,
        configurable: true,
    });
}

defineLazyGlobal('Buffer', () => commonjsBuiltin('node:buffer').Buffer);
defineLazyGlobal('process', () => commonjsBuiltin('node:process').default);
