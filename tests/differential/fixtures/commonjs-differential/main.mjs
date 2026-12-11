import { createRequire, isBuiltin } from 'node:module';

import report from './report.cjs';
import assignments, * as assignmentsNamespace from './assignments.cjs';
import * as objectNamespace from './object.cjs';
import * as reexportNamespace from './reexport.cjs';
import * as babelNamespace from './babel.cjs';
import { code as esmCycleCode } from './esm-cycle.mjs';
import data from './data.json' with { type: 'json' };
import * as detectedCjs from 'detected-cjs';
import * as detectedEsm from 'detected-esm';
import * as typedCjs from 'typed-cjs';
import * as lexerGetters from './lexer-getters.cjs';
import * as lexerLiteral from './lexer-literal.cjs';
import * as lexerReset from './lexer-reset.cjs';
import * as lexerTypeScript from './lexer-typescript.cjs';

const require = createRequire(import.meta.url);
const { codeOf } = report;

function sortedKeys(object) {
    return Object.keys(object).sort();
}

report.report('assignments keys', sortedKeys(assignmentsNamespace));
report.report('assignments default', sortedKeys(assignments));
report.report('object keys', sortedKeys(objectNamespace));
report.report('reexport keys', sortedKeys(reexportNamespace));
report.report('babel keys', sortedKeys(babelNamespace));
report.report('babel default', babelNamespace.default);
report.report('esm cycle', esmCycleCode);
report.report('json identity', require('./data.json') === data);
report.report('detected cjs', sortedKeys(detectedCjs));
report.report('detected esm', sortedKeys(detectedEsm));
report.report('typed cjs', sortedKeys(typedCjs));
report.report('lexer getters', sortedKeys(lexerGetters));
report.report('lexer literal', sortedKeys(lexerLiteral));
report.report('lexer reset', sortedKeys(lexerReset));
report.report('lexer typescript', sortedKeys(lexerTypeScript));

const literalCases = [
    'require-value',
    'require-member',
    'call-value',
    'method',
    'accessor',
    'async-method',
    'spread-call',
    'computed',
    'babel-filter',
    'babel-unfiltered',
    'redefined',
];

for (const name of literalCases) {
    const namespace = await import(`./literals/${name}.cjs`);

    report.report(`literal ${name}`, sortedKeys(namespace));
}

const live = require('./live.mjs');

live.increment();
report.report('live binding', live.count);
report.report('require esm keys', sortedKeys(require('./default.mjs')));
report.report('require esm is import', live === (await import('./live.mjs')));

report.report(
    'async code',
    codeOf(() => require('./async.mjs')),
);
report.report('async side effect', globalThis.asyncSideEffect === true);
report.report(
    'missing code',
    codeOf(() => require('./missing.cjs')),
);
report.report(
    'invalid code',
    codeOf(() => require(42)),
);
report.report('builtin paths', require.resolve.paths('node:fs'));
report.report(
    'builtin names',
    ['fs', 'node:fs', 'fs/promises', 'tuki:core', 'nope'].map(isBuiltin),
);

await import('./main.cjs');
