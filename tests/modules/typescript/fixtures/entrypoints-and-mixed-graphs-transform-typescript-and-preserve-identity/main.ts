import { value, Item } from './bridge.js';
import * as relative from './nested/dependency.mts';
import type { Missing } from './not-loaded.d.ts';

const absolute = await import(process.cwd() + '/nested/dependency.mts');
const normalized = await import('./nested/../nested/dependency.mts');
const result: number = new Item(value).value;

if (result !== 42 || relative !== absolute || relative !== normalized) {
    throw new Error('TypeScript graph or canonical identity failed');
}

if (globalThis.loads !== 1) {
    throw new Error('Module was loaded more than once');
}

console.log('@@TUKI_SCENARIO_COMPLETE@@');
