import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { url, missing, directory, trailing, dependency, builtin } from './nested/module.mjs';

assert(url.endsWith('/nested/module.mjs'), url);
equal(missing, url.replace('module.mjs', 'absent.mjs'));
equal(directory, url.replace('module.mjs', 'directory'));
equal(trailing, directory + '/');
assert(dependency.endsWith('/node_modules/metadata/index.js'), dependency);
equal(builtin, 'node:buffer');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
