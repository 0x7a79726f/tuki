function report(name, value) {
    console.log(JSON.stringify({ name, value }));
}

function check(name, operation) {
    try {
        report(name, operation());
    } catch (error) {
        report(name, { error: `${error.name}: ${error.message.split('\n')[0]}` });
    }
}

check('lodash', () => require('lodash').uniq([1, 1, 2, 3, 3]));
check('lodash-es require esm', () => require('lodash-es').uniq([4, 4, 5]));
check('zod require', () => require('zod').z.string().parse('value'));
check('nanoid require esm', () => require('nanoid/non-secure').customAlphabet('b', 4)());
check('hono require', () => new (require('hono').Hono)().routes.length);
check('semver require', () => require('semver').compare('2.0.0', '1.9.9'));
check('semver subpath', () => require('semver/functions/major')('3.1.4'));
check('uuid require', () => require('uuid').v5('tuki', require('uuid').v5.URL));
check('crypto-js require', () => require('crypto-js/sha1')('abc').toString());
check('crypto-js random', () => require('crypto-js').lib.WordArray.random(8).sigBytes);

import('zod').then((namespace) => {
    report('zod dynamic import', typeof namespace.z.number);
});

check('normalize-url through require ESM', () => {
    const { default: normalizeURL } = require('normalize-url');

    return normalizeURL('https://www.example.test:443/a/../b?z=2&a=1');
});
check('ufo through require', () => require('ufo').withQuery('/items', { name: 'a b' }));
