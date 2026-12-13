import { acquire } from './sources.mjs';

const suites = process.argv.slice(2);
if (!suites.length || suites.some((suite) => !['node', 'wpt'].includes(suite))) {
    throw new Error('Usage: node tests/compatibility/acquire.mjs node wpt');
}

for (const suite of suites) {
    const source = await acquire(suite);
    console.log(JSON.stringify(source));
}
