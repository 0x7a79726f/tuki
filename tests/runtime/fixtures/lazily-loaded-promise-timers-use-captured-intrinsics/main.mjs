import { assert, assertStrictEquals as equal } from '../harness/scenario.mjs';
Promise.withResolvers = () => {
    throw new Error('mutated withResolvers');
};

const { setTimeout, setImmediate } = await import('timers/promises');

equal(await setTimeout(1, 'timer'), 'timer');
equal(await setImmediate('immediate'), 'immediate');
console.log('@@TUKI_SCENARIO_COMPLETE@@');
