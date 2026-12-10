import { inspect } from 'node:util';
import { primordials } from 'tuki:core/primordials'
import { print } from 'tuki:core/ops';

function formatArgs(args) {
    let message = '';

    for (let i = 0; i < args.length; i++) {
        if (i !== 0) {
            message += ' ';
        }

        const arg = args[i];

        message += typeof arg === 'string'
            ? arg
            : inspect(arg);
    }

    return message;
}

function writeFunction(streamOrWriter) {
    if (typeof streamOrWriter === 'function') {
        return streamOrWriter;
    }

    if (streamOrWriter && typeof streamOrWriter.write === 'function') {
        return (data) => streamOrWriter.write(data);
    }

    return undefined;
}

const {
    Map: MapCtor,
    Error: ErrorCtor,
    String: StringCtor,
    MapPrototypeHas,
    MapPrototypeSet,
    MapPrototypeGet,
    MapPrototypeDelete,
    DateNow,
} = primordials;

class Console {
    #stdout;
    #stderr;
    #timers = new MapCtor();

    constructor(stdout, stderr) {
        this.#stdout =
            (stdout && writeFunction(stdout)) || (value => print(value, false));

        this.#stderr =
            (stderr && writeFunction(stderr)) || (value => print(value, true));
    }

    log(...args) {
        this.#stdout(formatArgs(args), false);
    }

    error(...args) {
        this.#stderr(formatArgs(args), true);
    }

    debug(...args) {
        this.#stdout(formatArgs(args), false);
    }

    info(...args) {
        this.#stdout(formatArgs(args), false);
    }

    warn(...args) {
        this.#stderr(formatArgs(args), true);
    }

    dir(value, options) {
        this.#stdout(inspect(value, options), false);
    }

    dirxml(value, options) {
        this.#stdout(inspect(value, options), false);
    }

    trace(...args) {
        const stack = new ErrorCtor().stack;

        this.#stderr(
            `${formatArgs(args)}\n${stack}`,
            true
        );
    }

    assert(condition, ...args) {
        if (!condition) {
            const message = args.length > 0
                ? formatArgs(args)
                : 'Assertion failed';

            this.#stderr(message, true);
        }
    }

    time(label = 'default') {
        label = StringCtor(label);

        if (MapPrototypeHas(this.#timers, label)) {
            this.#stderr(
                `Timer already exists: ${label}`,
                true
            );

            return;
        }

        MapPrototypeSet(this.#timers, label, DateNow());
    }

    timeEnd(label = 'default') {
        label = StringCtor(label);

        if (!MapPrototypeHas(this.#timers, label)) {
            this.#stderr(
                `No such label: ${label}`,
                true
            );

            return;
        }

        const duration =
            DateNow() - MapPrototypeGet(this.#timers, label);

        MapPrototypeDelete(this.#timers, label);

        this.#stdout(`${label}: ${duration}ms`, false);
    }
}

const console = new Console();
console.Console = Console;

export { console, Console };
export default console;