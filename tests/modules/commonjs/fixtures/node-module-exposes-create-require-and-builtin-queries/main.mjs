import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import Module, { builtinModules, createRequire, isBuiltin } from 'node:module';
import * as fs from 'node:fs';

const requireFromLib = createRequire(import.meta.url.replace(/main\.mjs$/, 'lib/'));

equal(requireFromLib('./value.cjs'), 'from lib');
assert(requireFromLib.resolve('./value.cjs').endsWith('value.cjs'), 'resolve path');
equal(requireFromLib.resolve.paths('node:fs'), null);
assert(Array.isArray(requireFromLib.resolve.paths('./value.cjs')), 'relative paths');
// Like Node, require() of a built-in returns the same object as its default export.
assert(requireFromLib('node:fs') === fs.default, 'builtins share exports');

assert(builtinModules.includes('fs'), 'fs is listed');
assert(isBuiltin('node:fs'), 'node:fs is builtin');
assert(isBuiltin('fs'), 'fs is builtin');
assert(!isBuiltin('tuki:core/commonjs'), 'private modules are not builtins');
assert(Module.createRequire === createRequire, 'Module statics');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
