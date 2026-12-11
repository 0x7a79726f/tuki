import { apply, ErrorConstructor } from './intrinsics.mjs';
import { diagnostic, emit } from './reporter.mjs';

const root = { name: '', parent: null, before: [], after: [] };

let group = root;

const cases = [];

let started = false;

function registering() {
    if (started) throw new ErrorConstructor('Registration after run() is not supported');
}

export function describe(name, callback) {
    registering();

    if (typeof name !== 'string' || !name || typeof callback !== 'function') {
        throw new ErrorConstructor('describe() requires a name and synchronous callback');
    }

    const parent = group;
    group = {
        name: parent.name ? `${parent.name} > ${name}` : name,
        parent,
        before: [],
        after: [],
    };

    try {
        if (callback() !== undefined)
            throw new ErrorConstructor('describe() callbacks must return undefined');
    } finally {
        group = parent;
    }
}

export function test(name, callback, options = {}) {
    registering();

    if (typeof name !== 'string' || !name || typeof callback !== 'function') {
        throw new ErrorConstructor('test() requires a name and callback');
    }

    for (const key of ['skip', 'xfail']) {
        if (options[key] !== undefined && (typeof options[key] !== 'string' || !options[key])) {
            throw new ErrorConstructor(`${key} requires a nonempty reason`);
        }
    }
    if (options.skip && options.xfail)
        throw new ErrorConstructor('A test cannot be skipped and expected to fail');
    const fullName = group.name ? `${group.name} > ${name}` : name;

    for (let index = 0; index < cases.length; index++) {
        if (cases[index].name === fullName)
            throw new ErrorConstructor(`Duplicate test: ${fullName}`);
    }
    cases[cases.length] = {
        name: fullName,
        callback,
        group,
        skip: options.skip,
        xfail: options.xfail,
    };
}

export function beforeEach(callback) {
    registering();

    if (typeof callback !== 'function')
        throw new ErrorConstructor('beforeEach() requires a callback');
    group.before[group.before.length] = callback;
}

export function afterEach(callback) {
    registering();

    if (typeof callback !== 'function')
        throw new ErrorConstructor('afterEach() requires a callback');
    group.after[group.after.length] = callback;
}

export async function run({ filter = '' } = {}) {
    registering();

    started = true;
    emit('start', { count: cases.length });

    let selected = 0;

    for (let index = 0; index < cases.length; index++) {
        const entry = cases[index];
        // The outer runner passes filters through a generated driver, never through globals.
        if (filter && !includes(entry.name, filter)) continue;
        selected++;
        if (entry.skip) {
            emit('result', { id: index, name: entry.name, status: 'skip', reason: entry.skip });
            continue;
        }

        const ancestry = [];

        let current = entry.group;
        while (current) {
            ancestry[ancestry.length] = current;
            current = current.parent;
        }

        let failed = false;

        let setupFinished = false;

        let cleanupFailed = false;

        let details = '';

        try {
            for (let depth = ancestry.length - 1; depth >= 0; depth--) {
                const hooks = ancestry[depth].before;

                for (let hook = 0; hook < hooks.length; hook++)
                    await apply(hooks[hook], undefined, []);
            }
            setupFinished = true;
            await apply(entry.callback, undefined, []);
        } catch (error) {
            failed = true;
            details = diagnostic(error);
        } finally {
            for (let depth = 0; depth < ancestry.length; depth++) {
                const hooks = ancestry[depth].after;

                for (let hook = hooks.length - 1; hook >= 0; hook--) {
                    try {
                        await apply(hooks[hook], undefined, []);
                    } catch (error) {
                        cleanupFailed = true;
                        details += `\nCleanup: ${diagnostic(error)}`;
                    }
                }
            }
        }

        let status = failed || cleanupFailed ? 'fail' : 'pass';
        // Cleanup failures are infrastructure failures even for an expected failing test.
        if (entry.xfail && !cleanupFailed && setupFinished) status = failed ? 'xfail' : 'xpass';
        emit('result', {
            id: index,
            name: entry.name,
            status,
            reason: entry.xfail,
            error: details || undefined,
        });
    }
    emit('complete', { count: cases.length, selected });
}

const stringIncludes = String.prototype.includes;
function includes(value, search) {
    return apply(stringIncludes, value, [search]);
}
