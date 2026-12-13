import timers, { promises } from 'node:timers';
import asyncTimers from 'node:timers/promises';
import fs from 'node:fs';
import asyncFs from 'node:fs/promises';
import { test, assertStrictEquals as equal } from '../../harness/mod.mjs';

test('promise module identities', () => {
    equal(timers.promises, asyncTimers);
    equal(promises, asyncTimers);
    equal(fs.promises, asyncFs);
});
