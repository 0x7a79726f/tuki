import * as timers from 'tuki:timers/mod';
import promises from 'node:timers/promises';
import { primordials } from 'tuki:core/primordials';

const { ObjectDefineProperty, Symbol } = primordials;
const custom = Symbol.for('nodejs.util.promisify.custom');
ObjectDefineProperty(timers.setTimeout, custom, { get: () => promises.setTimeout });
ObjectDefineProperty(timers.setImmediate, custom, { get: () => promises.setImmediate });

export { promises };

export {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    setImmediate,
    clearImmediate,
} from 'tuki:timers/mod';

export default {
    ...timers,
    promises,
};
