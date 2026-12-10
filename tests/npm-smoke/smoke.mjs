import _ from 'lodash';
import { chunk, kebabCase } from 'lodash-es';
import { z } from 'zod';
import { customAlphabet } from 'nanoid/non-secure';
import { nanoid } from 'nanoid';
import { Hono } from 'hono';
import semver, { satisfies } from 'semver';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function report(name, value) {
    console.log(JSON.stringify({ name, value }));
}

async function check(name, operation) {
    try {
        report(name, await operation());
    } catch (error) {
        report(name, { error: `${error.name}: ${error.message.split('\n')[0]}` });
    }
}

await check('lodash default', () => _.chunk([1, 2, 3, 4, 5], 2));
await check('lodash require identity', () => require('lodash') === _);
await check('lodash-es named', () => [chunk(['a', 'b', 'c'], 2), kebabCase('Tuki Runtime')]);
await check('lodash-es require', () => require('lodash-es').camelCase('tuki runtime'));

await check('zod parse', () => {
    const schema = z.object({
        name: z.string(),
        version: z.number().int(),
    });

    return schema.parse({ name: 'tuki', version: 1 });
});
await check('zod issues', () => {
    const result = z.string().min(3).safeParse('no');

    return result.success ? 'unexpected success' : result.error.issues[0].code;
});
await check('zod require shares format', () => typeof require('zod').z.object);

await check('nanoid non-secure', () => customAlphabet('a', 6)());
await check('nanoid secure length', () => nanoid().length);

await check('hono routes', () => {
    const app = new Hono();

    app.get('/users/:id', (context) => context.text(context.req.param('id')));

    return app.routes.map((route) => `${route.method} ${route.path}`);
});
await check('hono require', () => typeof require('hono').Hono);

await check('semver default', () => semver.valid('1.2.3-beta.1'));
await check('semver named', () => satisfies('1.4.0', '^1.2.0'));
await check('semver require identity', () => require('semver').satisfies === satisfies);
