import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import processDefault, { env, nextTick, version } from 'node:process';
import bare from 'process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const [required, prefixed, commonjsGlobal] = require('./identity.cjs');
const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'process');

assert(process === processDefault, 'default import');
assert(process === bare, 'bare import');
assert(process === required, 'bare require');
assert(process === prefixed, 'prefixed require');
assert(process === commonjsGlobal, 'CommonJS global');
assert(env === process.env, 'named env');
assert(nextTick === process.nextTick, 'named nextTick');
equal(version, process.version);

equal(typeof descriptor.get, 'function');
equal(descriptor.enumerable, false);
equal(descriptor.configurable, true);
equal(Object.prototype.toString.call(process), '[object process]');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
