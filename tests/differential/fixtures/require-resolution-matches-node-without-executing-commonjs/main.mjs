import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
for (const specifier of ['dual', './plain', './directory', 'buffer', 'node:fs']) {
    const resolved = require.resolve(specifier);
    console.log(resolved === 'buffer' ? 'node:buffer' : resolved);
}
let caught;
try {
    require.resolve('inexact');
} catch (error) {
    caught = error;
}
if (caught?.code !== 'MODULE_NOT_FOUND') throw new Error('Inexact export target resolved');
