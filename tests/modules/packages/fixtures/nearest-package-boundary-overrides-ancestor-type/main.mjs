import value from './nested/module.js';

if (value !== 42) throw new Error('Wrong package scope');

console.log('@@TUKI_SCENARIO_COMPLETE@@');
