// META: {"runtimes":["tuki"]}
import { readFile } from 'node:fs';
import { test, assert } from '../harness/mod.mjs';

test('filesystem callbacks use captured promise methods', async () => {
    const original = Promise.prototype.then;

    Promise.prototype.then = () => {
        throw new Error('mutated then');
    };

    try {
        const text = await new Promise((resolve, reject) => {
            readFile(import.meta.filename, 'utf8', (error, value) => {
                if (error) {
                    reject(error);
                    return;
                }

                resolve(value);
            });
        });

        assert(text.includes('filesystem callbacks use captured promise methods'));
    } finally {
        Promise.prototype.then = original;
    }
});
