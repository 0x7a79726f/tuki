import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
JSON.parse = () => {
    throw new Error('Mutable JSON.parse was used');
};

const data = await import('./data.json', { with: { type: 'json' } });

equal(data.default.answer, 42);

let caught;

try {
    await import('./null-byte.json', { with: { type: 'json' } });
} catch (error) {
    caught = error;
}

assert(caught instanceof SyntaxError);
assert(caught.message.includes('null-byte.json'), caught.message);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
