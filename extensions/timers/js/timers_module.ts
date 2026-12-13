import * as timers from 'tuki:timers/mod';
import promises from 'node:timers/promises';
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
