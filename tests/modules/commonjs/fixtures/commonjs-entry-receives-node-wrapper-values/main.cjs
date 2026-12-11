const { assert, assertStrictEquals: equal } = require('../harness/scenario.mjs');
assert(this === exports, 'this is exports');
assert(module.exports === exports, 'module.exports is exports');
assert(require.main === module, 'require.main is the entry module');
assert(module.id === '.', module.id);
assert(module.loaded === false, 'entry is still loading');
equal(__filename, module.filename);
assert(__filename.startsWith(__dirname), __dirname);
equal(__filename.slice(__dirname.length + 1), 'main.cjs');
assert(require.cache[__filename] === module, 'entry is cached');

const keys = Object.keys(module).slice(0, 7).join(',');

equal(keys, 'id,path,exports,filename,loaded,children,paths');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
