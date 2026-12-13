import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import { fail, trace } from './unicode.ts';
import { Console } from 'console';

try {
    fail();
} catch (error) {
    assert(error.stack.includes('unicode.ts:3:38'), error.stack);
}

let output;
const logger = new Console({
    write(text) {
        output = text;
    },
});

trace(logger);

assert(output.includes('unicode.ts:6:12'), output);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
