import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
let denied = false;
const fromEval = eval("import('tuki:core/ops');\n//# sourceURL=node:fs");

denied = false;

try {
    await fromEval;
} catch {
    denied = true;
}

assert(denied);
console.log('@@TUKI_SCENARIO_COMPLETE@@');
