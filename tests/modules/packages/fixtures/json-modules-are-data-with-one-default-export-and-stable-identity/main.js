import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import config from './config.json' with { type: 'json' };
import packageConfig from 'json/config' with { type: 'json' };

const namespace = await import('./config.json', { with: { type: 'json' } });
const data = await import('./not-code.json', { with: { type: 'json' } });

equal(namespace.default, config);
equal(Object.keys(namespace).join(','), 'default');
equal(config.answer, 42);
equal(config.__proto__.data, true);
equal(Object.getPrototypeOf(config), Object.prototype);
equal(packageConfig.package, true);
equal(globalThis.executed, undefined);
equal(typeof data.default.text, 'string');

let malformed;

try {
    await import('./malformed.json', { with: { type: 'json' } });
} catch (error) {
    malformed = error;
}

assert(malformed instanceof SyntaxError);
assert(malformed.message.includes('malformed.json'), malformed.message);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
