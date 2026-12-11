import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
import assignments, { alpha, beta, gamma } from './assignments.cjs';
import * as objectNamespace from './object.cjs';
import { helper, value } from './reexport.cjs';
import { alpha as starred } from './star.cjs';
import transpiled, { named } from './transpiled.cjs';

equal(alpha, 1);
equal(beta, 2);
equal(gamma, 3);
equal(assignments.alpha, 1);
equal(helper(), 'helper');
equal(value, 4);
equal(objectNamespace['quoted-name'], 5);
equal(objectNamespace['module.exports'], objectNamespace.default);
equal(starred, 1);
equal(transpiled.default, 'default value');
equal(named, 'named value');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
