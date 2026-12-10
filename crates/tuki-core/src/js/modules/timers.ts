import * as timers from 'tuki:core/timers';

export {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    setImmediate,
    clearImmediate,
} from 'tuki:core/timers';

export default {
    ...timers,
};
