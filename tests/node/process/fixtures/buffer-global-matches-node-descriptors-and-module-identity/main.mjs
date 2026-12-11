import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { Buffer as NodeBuffer } from 'node:buffer';
import buffer from 'buffer';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');

equal(typeof descriptor.get, 'function');
equal(typeof descriptor.set, 'function');
equal(descriptor.get.name, 'get');
equal(descriptor.set.name, 'set');
equal(descriptor.enumerable, false);
equal(descriptor.configurable, true);

const [bare, prefixed] = require('./identity.cjs');

assert(Buffer === NodeBuffer, 'ESM named import');
assert(Buffer === buffer.Buffer, 'ESM default import');
assert(Buffer === bare, 'bare require');
assert(Buffer === prefixed, 'prefixed require');

const zeroed = Buffer.alloc(4);

equal(zeroed.join(','), '0,0,0,0');
equal(Buffer.allocUnsafe(3).length, 3);
equal(Buffer.from('hi').toString('hex'), '6869');

globalThis.Buffer = 1;

const replaced = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');

equal(Buffer, 1);
equal(typeof replaced.get, 'function');
assert(require('node:buffer').Buffer === NodeBuffer, 'module keeps its export');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
