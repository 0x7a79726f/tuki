import { builtinModules, createRequire, isBuiltin, Module } from 'tuki:core/commonjs';
import { primordials } from 'tuki:core/primordials';

const { ObjectFreeze } = primordials;

// Tuki does not map stack traces through source maps, so support stays disabled, which
// is Node's default without --enable-source-maps.
const sourceMapsSupport = ObjectFreeze({
    __proto__: null,
    enabled: false,
    nodeModules: false,
    generatedCode: false,
});

export function getSourceMapsSupport() {
    return sourceMapsSupport;
}

/**
 * Node caches source maps only while source map support is enabled and returns
 * undefined otherwise, without validating its argument.
 */
export function findSourceMap(_path: unknown): undefined {
    return undefined;
}

Module.findSourceMap = findSourceMap;
Module.getSourceMapsSupport = getSourceMapsSupport;

export { builtinModules, createRequire, isBuiltin, Module };

export default Module;
