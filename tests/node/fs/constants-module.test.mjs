import constants from 'node:constants';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { test, assert, assertStrictEquals as equal } from '../../harness/mod.mjs';

const require = createRequire(import.meta.url);

test('node:constants merges the os and fs constants', () => {
    equal(require('constants'), constants);
    equal(require('node:constants'), constants);
    assert(Object.isFrozen(constants), 'frozen');

    const groups = [
        os.constants.dlopen,
        os.constants.errno,
        os.constants.priority,
        os.constants.signals,
        fs.constants,
    ];

    for (const group of groups) {
        for (const [name, value] of Object.entries(group)) {
            equal(constants[name], value, name);
        }
    }
});
