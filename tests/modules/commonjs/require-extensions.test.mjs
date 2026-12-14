import { createRequire, Module } from 'node:module';
import { readFileSync } from 'node:fs';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

test('require.extensions is shared and custom suffixes participate in resolution', () => {
    equal(require.extensions, Module._extensions);
    const previous = require.extensions['.tukitest'];
    try {
        require.extensions['.tukitest'] = (module, filename) => {
            module._compile(
                'module.exports = ' + JSON.stringify(readFileSync(filename, 'utf8').trim()),
                filename,
            );
        };
        const filename = require.resolve('./fixtures/extensions/message');
        equal(require('./fixtures/extensions/message'), 'custom source');
        equal(require('./fixtures/extensions/message.tukitest'), 'custom source');
        delete require.cache[filename];
    } finally {
        if (previous === undefined) delete require.extensions['.tukitest'];
        else require.extensions['.tukitest'] = previous;
    }
});
