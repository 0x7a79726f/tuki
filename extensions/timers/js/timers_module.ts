import * as timers from 'tuki:timers/mod';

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
};
