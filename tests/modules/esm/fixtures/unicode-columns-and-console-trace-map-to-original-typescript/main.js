import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { fail, trace } from './unicode.ts';
import { Console } from 'console';
import { Writable } from 'stream';

try {
    fail();
} catch (error) {
    assert(error.stack.includes('unicode.ts:3:38'), error.stack);
}

let output;
const logger = new Console(
    new Writable({
        write(chunk, _encoding, callback) {
            output = String(chunk);
            callback();
        },
    }),
);

trace(logger);

assert(output.includes('unicode.ts:6:12'), output);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
