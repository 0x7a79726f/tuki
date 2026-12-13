import { hrtime, memoryUsage } from 'node:process';
import { domainToASCII, domainToUnicode } from 'node:url';

const inputs = [
    'https://user:password@example.test:8443/catalog/items?page=2&tag=a+b#details',
    'https://名.test/a/../b?name=💩&empty=&duplicate=1&duplicate=2',
    'http://[2001:db8::1]:8080/a%20b?q=%EF%BF%BD',
    'file:///home/example/project/index.ts',
];
const query = 'name=a+b&tag=%F0%9F%92%A9&tag=second&empty=&page=2';
const url = new URL(inputs[0]);
const pattern =
    typeof URLPattern === 'function'
        ? new URLPattern({
              protocol: 'https',
              hostname: ':sub.example.test',
              pathname: '/items/:id(\\d+)',
          })
        : undefined;
const patternInput = 'https://shop.example.test/items/123?sort=asc';
let sink = 0;

const cases = [
    ['construct', 10000, (index) => new URL(inputs[index % inputs.length]).href.length],
    [
        'construct-base',
        10000,
        (index) => new URL(`../items/${index}?q=a+b`, inputs[0]).pathname.length,
    ],
    ['get-component', 100000, () => url.hostname.length],
    [
        'set-component',
        30000,
        (index) => {
            url.pathname = `/catalog/items/${index}`;
            return url.pathname.length;
        },
    ],
    [
        'get-all',
        20000,
        () =>
            url.href.length +
            url.origin.length +
            url.protocol.length +
            url.username.length +
            url.password.length +
            url.host.length +
            url.hostname.length +
            url.port.length +
            url.pathname.length +
            url.search.length +
            url.hash.length,
    ],
    ['serialize', 100000, () => url.toString().length],
    ['params-parse', 10000, () => new URLSearchParams(query).size],
    [
        'params-mutate',
        10000,
        (index) => {
            const params = new URLSearchParams(query);

            params.append('item', String(index));
            params.set('page', '3');
            params.delete('tag', 'second');
            params.sort();

            return params.toString().length;
        },
    ],
    [
        'params-iterate',
        20000,
        () => {
            let length = 0;

            for (const [name, value] of url.searchParams) {
                length += name.length + value.length;
            }

            return length;
        },
    ],
    ['idna-ascii', 20000, () => domainToASCII('名.éxample.test').length],
    ['idna-unicode', 20000, () => domainToUnicode('xn--eqr.xn--xample-9ua.test').length],
];

if (pattern !== undefined) {
    cases.push(
        [
            'pattern-compile',
            1000,
            () => new URLPattern({ pathname: '/items/:id(\\d+)' }).pathname.length,
        ],
        ['pattern-test', 20000, () => Number(pattern.test(patternInput))],
        ['pattern-exec', 10000, () => pattern.exec(patternInput).pathname.groups.id.length],
    );
}

const timings = [];

for (const [name, iterations, operation] of cases) {
    for (let index = 0; index < Math.min(iterations, 200); index++) {
        sink += operation(index);
    }

    let checksum = 0;
    const start = hrtime.bigint();

    for (let index = 0; index < iterations; index++) {
        checksum += operation(index);
    }

    const elapsed = hrtime.bigint() - start;

    sink += checksum;
    timings.push({ name, iterations, nanoseconds: Number(elapsed), checksum });
}

const memory = [];

for (let round = 0; round < 6; round++) {
    let checksum = 0;

    for (let index = 0; index < 10000; index++) {
        const value = new URL(inputs[index % inputs.length]);
        const params = value.searchParams;

        params.append('allocation', String(index));
        checksum += value.href.length + params.size;
    }

    sink += checksum;
    memory.push({ round, rss: memoryUsage().rss, checksum });
}

console.log(JSON.stringify({ timings, memory, sink, urlPattern: pattern !== undefined }));
