import { createRequire } from 'node:module';
import * as imported from './value.mjs';

const require = createRequire(import.meta.url);
const dynamic = await import('./value.mjs');
const required = require('./value.mjs');

console.log(JSON.stringify([imported === dynamic, dynamic === required, globalThis.evaluations]));
