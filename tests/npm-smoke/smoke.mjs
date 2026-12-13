import _ from 'lodash';
import { chunk, kebabCase } from 'lodash-es';
import { z } from 'zod';
import { customAlphabet } from 'nanoid/non-secure';
import { nanoid } from 'nanoid';
import { Hono } from 'hono';
import { streamText } from 'hono/streaming';
import { contextStorage, getContext, tryGetContext } from 'hono/context-storage';
import { Readable } from 'node:stream';
import { text as consumeText } from 'node:stream/consumers';
import { RegExpRouter } from 'hono/router/reg-exp-router';
import { nanoid as insecureNanoid } from 'nanoid/non-secure';
import semver, { satisfies } from 'semver';
import { v4 as uuidv4, v5 as uuidv5, v7 as uuidv7, validate, version } from 'uuid';
import { CompactSign, SignJWT, compactVerify, jwtVerify } from 'jose';
import CryptoJS from 'crypto-js';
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
await check('lodash deep operations', () => {
    const source = { nested: { list: [1, { value: 2 }] } };
    const copy = _.cloneDeep(source);

    copy.nested.list[1].value = 3;

    return [source.nested.list[1].value, _.merge({ a: { b: 1 } }, { a: { c: 2 } })];
});
await check('lodash template', () => _.template('hello <%= name %>')({ name: 'tuki' }));
await check('lodash detects the global Buffer', () => _.isBuffer(Buffer.from('tuki')));
await check('lodash debounce uses timers', async () => {
    const calls = [];
    const debounced = _.debounce((value) => calls.push(value), 5);

    debounced('first');
    debounced('second');

    await new Promise((resolve) => setTimeout(resolve, 30));

    return calls;
});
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
await check('zod transforms and async refinements', async () => {
    const schema = z
        .string()
        .transform((value) => value.length)
        .refine(async (length) => length > 2, 'too short');

    const accepted = await schema.parseAsync('tuki');
    const rejected = await schema.safeParseAsync('no');

    return [accepted, rejected.success, rejected.error.issues[0].message];
});
await check('zod discriminated union', () => {
    const shape = z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('circle'), radius: z.number() }),
        z.object({ kind: z.literal('square'), size: z.number() }),
    ]);

    return shape.parse({ kind: 'square', size: 2 });
});

await check('nanoid non-secure', () => customAlphabet('a', 6)());
await check('nanoid non-secure default', () => insecureNanoid().length);
await check('nanoid secure length', () => nanoid().length);
await check('nanoid secure alphabet', () => /^[A-Za-z0-9_-]{21}$/.test(nanoid()));

await check('hono routes', () => {
    const app = new Hono();

    app.get('/users/:id', (context) => context.text(context.req.param('id')));

    return app.routes.map((route) => `${route.method} ${route.path}`);
});
await check('hono streaming through Node Web adapters', async () => {
    const app = new Hono();
    app.get('/stream', (context) =>
        streamText(context, async (stream) => {
            await stream.write('first ');
            await stream.writeln('second');
        }),
    );

    const response = await app.request('http://localhost/stream');
    return {
        status: response.status,
        text: await consumeText(Readable.fromWeb(response.body)),
    };
});

await check('hono context storage isolates concurrent requests', async () => {
    const app = new Hono();
    app.use(contextStorage());
    app.get('/requests/:id', async (context) => {
        await new Promise((resolve) => setImmediate(resolve));
        const before = getContext().req.param('id');
        await Promise.resolve();

        return context.json([before, getContext().req.param('id')]);
    });

    const responses = await Promise.all(
        ['first', 'second'].map(async (id) => {
            const response = await app.request(`/requests/${id}`);

            return response.json();
        }),
    );

    return [responses, tryGetContext() === undefined];
});

await check('hono require', () => typeof require('hono').Hono);
await check('hono router matches parameters', () => {
    const router = new RegExpRouter();

    router.add('GET', '/users/:id', 'user');
    router.add('GET', '/static', 'static');

    const [handlers, parameters] = router.match('GET', '/users/42');

    return handlers.map(([[handler], indexes]) => [handler, parameters[indexes.id]]);
});

await check('semver default', () => semver.valid('1.2.3-beta.1'));
await check('semver named', () => satisfies('1.4.0', '^1.2.0'));
await check('semver require identity', () => require('semver').satisfies === satisfies);
await check('semver ranges and sorting', () => [
    semver.sort(['1.10.0', '1.2.0', '1.2.0-rc.1']),
    semver.inc('1.2.3', 'prerelease', 'beta'),
    semver.coerce('v2.3').version,
    semver.intersects('^1.2.0', '>=1.5.0 <2.0.0'),
    semver.maxSatisfying(['1.0.0', '1.4.2', '2.0.0'], '~1.4.0'),
]);

await check('uuid random versions', () => {
    const random = uuidv4();
    const ordered = uuidv7();

    return [validate(random), version(random), validate(ordered), version(ordered)];
});
await check('uuid name based', () => uuidv5('tuki', uuidv5.DNS));
await check('uuid require identity', () => require('uuid').validate === validate);

const joseSecret = new TextEncoder().encode('a-string-secret-at-least-256-bits-long');

await check('jose HS256 compact sign and verify', async () => {
    const payload = new TextEncoder().encode('{"sub":"tuki"}');
    const token = await new CompactSign(payload)
        .setProtectedHeader({ alg: 'HS256' })
        .sign(joseSecret);
    const verified = await compactVerify(token, joseSecret);

    return [token, new TextDecoder().decode(verified.payload), verified.protectedHeader];
});
await check('jose rejects a modified signature', async () => {
    const payload = new TextEncoder().encode('{}');
    const token = await new CompactSign(payload)
        .setProtectedHeader({ alg: 'HS256' })
        .sign(joseSecret);

    await compactVerify(`${token.slice(0, -2)}AA`, joseSecret);
});
await check('jose JWT claims', async () => {
    const token = await new SignJWT({ sub: 'tuki' })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt(1700000000)
        .sign(joseSecret);
    const { payload } = await jwtVerify(token, joseSecret, {
        currentDate: new Date(1700000001000),
    });

    return [token, payload];
});

await check('crypto-js digests', () => [
    CryptoJS.MD5('abc').toString(),
    CryptoJS.SHA256('abc').toString(),
    CryptoJS.HmacSHA512('message', 'key').toString(CryptoJS.enc.Base64),
    CryptoJS.PBKDF2('password', 'salt', { keySize: 4, iterations: 2 }).toString(),
]);
await check('crypto-js secure random', () => CryptoJS.lib.WordArray.random(16).sigBytes);
await check('crypto-js AES round trip', () => {
    const encrypted = CryptoJS.AES.encrypt('message', 'passphrase').toString();

    return CryptoJS.AES.decrypt(encrypted, 'passphrase').toString(CryptoJS.enc.Utf8);
});

await check('normalize-url uses native URL and live search parameters', async () => {
    const { default: normalizeURL } = await import('normalize-url');

    return [
        normalizeURL('HTTP://www.Example.test:80/a/../b/?utm_source=fixture&z=2&a=1#hash'),
        normalizeURL('https://名.test/a%20b?x=%FF', { stripWWW: false }),
    ];
});
await check('ufo URL and query composition', async () => {
    const { joinURL, withQuery, parseURL, parseQuery } = await import('ufo');

    return [
        withQuery(joinURL('https://example.test/base/', '/items'), { tag: ['a b', '💩'], page: 2 }),
        parseURL('https://user:pass@example.test:8080/a?x=1#h'),
        parseQuery('x=1&x=2&name=a+b'),
    ];
});
