(() => {
    const printFunction = Tuki.print;

    function inspect(value, {
        depth = 2,
        colors = undefined,
        breakLength = 80,
        maxArrayLength = 100,
    } = {}) {
        colors ??= !Tuki.noColor;
        const seen = new Set();

        const styles = {
            string: [32, 39],
            number: [33, 39],
            bigint: [33, 39],
            boolean: [33, 39],
            undefined: [90, 39],
            null: [1, 22],
            symbol: [32, 39],
            special: [36, 39],
            regexp: [31, 39],
            date: [35, 39],
        };

        function style(text, type) {
            if (!colors || !styles[type]) return text;

            const [open, close] = styles[type];
            return `\x1b[${open}m${text}\x1b[${close}m`;
        }

        function visibleLength(text) {
            return text.replace(/\x1b\[[0-9;]*m/g, '').length;
        }

        function indent(level) {
            return '  '.repeat(level);
        }

        function quote(value) {
            return "'" + JSON.stringify(value)
                .slice(1, -1)
                .replace(/\\"/g, '"')
                .replace(/'/g, "\\'") + "'";
        }

        function formatKey(key) {
            if (typeof key === 'symbol') {
                return `[${style(String(key), 'symbol')}]`;
            }

            return /^[a-zA-Z_$][\w$]*$/.test(key)
                ? key
                : style(quote(key), 'string');
        }

        function group(open, close, entries, level) {
            if (entries.length === 0) {
                return `${open}${close}`;
            }

            const inline = `${open} ${entries.join(', ')} ${close}`;

            if (
                !inline.includes('\n') &&
                visibleLength(inline) + indent(level).length <= breakLength
            ) {
                return inline;
            }

            return `${open}\n${entries
                .map(entry => `${indent(level + 1)}${entry}`)
                .join(',\n')}\n${indent(level)}${close}`;
        }

        function formatProperty(descriptor, level) {
            if ('value' in descriptor) {
                return format(descriptor.value, level);
            }

            if (descriptor.get && descriptor.set) {
                return style('[Getter/Setter]', 'special');
            }

            if (descriptor.get) {
                return style('[Getter]', 'special');
            }

            return style('[Setter]', 'special');
        }

        function format(value, level) {
            if (value === null) {
                return style('null', 'null');
            }

            switch (typeof value) {
                case 'undefined':
                    return style('undefined', 'undefined');

                case 'string':
                    return style(quote(value), 'string');

                case 'number':
                    return style(
                        Object.is(value, -0) ? '-0' : String(value),
                        'number'
                    );

                case 'bigint':
                    return style(`${value}n`, 'bigint');

                case 'boolean':
                    return style(String(value), 'boolean');

                case 'symbol':
                    return style(String(value), 'symbol');

                case 'function':
                    return style(
                        value.name
                            ? `[Function: ${value.name}]`
                            : '[Function (anonymous)]',
                        'special'
                    );
            }

            if (value instanceof Error) {
                const message = Error.prototype.toString.call(value);
                const stack = value.stack;

                if (typeof stack !== 'string' || !stack) {
                    return message;
                }

                return stack.startsWith(message)
                    ? stack
                    : `${message}\n${stack}`;
            }

            if (value instanceof Date) {
                const time = Date.prototype.getTime.call(value);

                return style(
                    Number.isNaN(time)
                        ? 'Invalid Date'
                        : Date.prototype.toISOString.call(value),
                    'date'
                );
            }

            if (value instanceof RegExp) {
                return style(
                    RegExp.prototype.toString.call(value),
                    'regexp'
                );
            }

            if (seen.has(value)) {
                return style('[Circular]', 'special');
            }

            if (level > depth) {
                const name = Array.isArray(value) ? 'Array' : 'Object';
                return style(`[${name}]`, 'special');
            }

            seen.add(value);

            try {
                if (Array.isArray(value)) {
                    const entries = [];
                    const length = Math.min(value.length, maxArrayLength);

                    for (let i = 0; i < length; i++) {
                        const descriptor =
                            Object.getOwnPropertyDescriptor(value, i);

                        entries.push(descriptor
                            ? formatProperty(descriptor, level + 1)
                            : style('<empty>', 'special')
                        );
                    }

                    if (value.length > length) {
                        entries.push(
                            `... ${value.length - length} more items`
                        );
                    }

                    return group('[', ']', entries, level);
                }

                if (value instanceof Map) {
                    const entries = [];

                    for (const [key, val] of value) {
                        if (entries.length >= maxArrayLength) break;

                        entries.push(
                            `${format(key, level + 1)} => ${format(val, level + 1)}`
                        );
                    }

                    if (value.size > entries.length) {
                        entries.push(
                            `... ${value.size - entries.length} more items`
                        );
                    }

                    return group(`Map(${value.size}) {`, '}', entries, level);
                }

                if (value instanceof Set) {
                    const entries = [];

                    for (const item of value) {
                        if (entries.length >= maxArrayLength) break;
                        entries.push(format(item, level + 1));
                    }

                    if (value.size > entries.length) {
                        entries.push(
                            `... ${value.size - entries.length} more items`
                        );
                    }

                    return group(`Set(${value.size}) {`, '}', entries, level);
                }

                const descriptors =
                    Object.getOwnPropertyDescriptors(value);

                const entries = Reflect.ownKeys(descriptors)
                    .filter(key => descriptors[key].enumerable)
                    .map(key => {
                        const val = formatProperty(
                            descriptors[key],
                            level + 1
                        );

                        return `${formatKey(key)}: ${val}`;
                    });

                return group('{', '}', entries, level);
            } finally {
                seen.delete(value);
            }
        }

        return format(value, 0);
    }

    class Console {
        #stdout;
        #stderr;

        constructor(stdout, stderr) {
            this.#stdout = stdout || ((v) => printFunction(v, false));
            this.#stderr = stderr || ((v) => printFunction(v, true));
        }

        log(...args) {
            const message = args.map(arg => inspect(arg)).join(' ');
            this.#stdout(message, false);
        }

        error(...args) {
            const message = args.map(arg => inspect(arg)).join(' ');
            this.#stderr(message, true);
        }

        debug(...args) {
            return this.log(...args);
        }

        info(...args) {
            return this.log(...args);
        }

        warn(...args) {
            return this.error(...args);
        }

        dir(value, options) {
            const message = inspect(value, options);
            this.#stdout(message, false);
        }

        dirxml(value, options) {
            return this.dir(value, options);
        }

        trace(...args) {
            const message = args.map(arg => inspect(arg)).join(' ');
            const stack = new Error().stack;
            this.#stderr(`${message}\n${stack}`, true);
        }

        assert(condition, ...args) {
            if (!condition) {
                const message = args.length > 0
                    ? args.map(arg => inspect(arg)).join(' ')
                    : 'Assertion failed';
                this.#stderr(message, true);
            }
        }

        time(label) {
            if (!this._timers) {
                this._timers = new Map();
            }
            this._timers.set(label, Date.now());
        }

        timeEnd(label) {
            if (this._timers && this._timers.has(label)) {
                const startTime = this._timers.get(label);
                const duration = Date.now() - startTime;
                this.#stdout(`${label}: ${duration}ms`, false);
                this._timers.delete(label);
            } else {
                this.#stderr(`No such label: ${label}`, true);
            }
        }
    }

    const console = new Console();
    console.Console = Console;
    globalThis.console = console;
})();