import value from 'fixture';
import patterned from 'fixture/feature/value';
import config from 'fixture/config' with { type: 'json' };
import self from 'application/value';
import internal from '#value';

console.log(JSON.stringify([value, patterned, config.answer, self, internal]));

for (const specifier of [
    'fixture',
    'fixture/feature/value',
    '#value',
    './does-not-exist.mjs',
    './directory',
    './value.mjs?query#fragment',
]) {
    console.log(import.meta.resolve(specifier));
}

for (const [specifier, options] of [
    ['fixture/private.mjs', undefined],
    ['fixture/config?query', undefined],
    ['fixture?query', undefined],
    ['#value?query', undefined],
    ['not-installed', undefined],
    ['#missing', undefined],
    ['./value', undefined],
    ['./directory', undefined],
    ['fixture/config', undefined],
    ['fixture/config', { with: { type: 'unknown' } }],
    ['./uncached.json', { with: { type: 'json', unsupported: 'x' } }],
    ['./value.mjs', { with: { type: 'json' } }],
]) {
    try {
        await import(specifier, options);
        console.log('unexpected success');
    } catch (error) {
        console.log(error.name + ':' + error.code);
    }
}

const first = await import('./value.mjs');
const empty = await import('./value.mjs', { with: {} });
const query = await import('./value.mjs?query');
const again = await import('./value.mjs?query');
const fragment = await import('./value.mjs#fragment');
const json = await import('fixture/config', { with: { type: 'json' } });

console.log(
    JSON.stringify([
        first === empty,
        query === again,
        first !== query,
        first !== fragment,
        json.default === config,
    ]),
);
