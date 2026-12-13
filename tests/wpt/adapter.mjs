// Use the official harness's shell environment. This does not emulate a browser global.
// `test` holds a module URL, or the source of a test and the scripts it loads, which run
// as one classic script.
export async function runWpt(test, expectedFailures) {
    globalThis.self = globalThis;
    globalThis.GLOBAL = {
        isWindow: () => false,
        isWorker: () => false,
        isShadowRealm: () => false,
    };

    if (test.allVariants) {
        // An empty filter executes every corpus row once, including every subset
        // named by the upstream include/exclude variants.
        globalThis.location = { search: '' };
    }

    if (Object.keys(test.fixtures ?? {}).length) {
        // This is a test fixture loader, not a Fetch implementation. Only the
        // manifest's verified local resources can be read, even on networked hosts.
        globalThis.fetch = async (name) => {
            if (!Object.hasOwn(test.fixtures, name)) {
                throw new Error(`WPT requested an unpinned fixture: ${name}`);
            }

            const text = test.fixtures[name];

            return {
                json: async () => JSON.parse(text),
                text: async () => text,
            };
        };
    }

    // Some tests create objects of interfaces that the runtime lacks while they load. Empty
    // classes let them load, and the subtests that use these interfaces are expected to fail.
    for (const name of test.placeholders) {
        if (!(name in globalThis)) globalThis[name] = { [name]: class {} }[name];
    }
    await import('./vendor/resources/testharness.js');
    setup({ explicit_done: true });

    // A browser keeps a test page open until the harness completes. Timers that do not keep
    // the runtime alive, such as those of AbortSignal.timeout(), need the same guarantee.
    const keepAlive = setInterval(() => {}, 1000);
    add_completion_callback(() => clearInterval(keepAlive));

    const results = [];
    add_result_callback((result) => {
        results.push({ name: result.name, status: result.status, message: result.message });
    });
    add_completion_callback((tests, status) => {
        if (status.status !== 0)
            throw new Error(`WPT harness status ${status.status}: ${status.message}`);
        if (tests.length !== results.length || !results.length)
            throw new Error('Incomplete WPT results');
        console.log('@@TUKI_TEST@@' + JSON.stringify({ type: 'start', count: results.length }));

        const seen = new Set();

        for (let index = 0; index < results.length; index++) {
            const result = results[index];

            const expectation = expectedFailures[result.name];

            const reason = expectation?.reason;
            if (reason) seen.add(result.name);

            const passed = result.status === 0;
            // FAIL and PRECONDITION_FAILED, which tests report for unsupported optional
            // features, can match an expectation. TIMEOUT and NOTRUN remain failures.
            const expectedStatus = result.status === 1 || result.status === 4;
            const outcome =
                reason &&
                (passed || (expectedStatus && result.message.includes(expectation.includes)))
                    ? passed
                        ? 'xpass'
                        : 'xfail'
                    : passed
                      ? 'pass'
                      : 'fail';
            console.log(
                '@@TUKI_TEST@@' +
                    JSON.stringify({
                        type: 'result',
                        id: index,
                        name: result.name,
                        status: outcome,
                        reason,
                        error: result.message ?? undefined,
                    }),
            );
        }
        if (Object.keys(expectedFailures).some((name) => !seen.has(name)))
            throw new Error('Stale WPT expectation did not match a test');
        console.log(
            '@@TUKI_TEST@@' +
                JSON.stringify({ type: 'complete', count: tests.length, selected: tests.length }),
        );
    });
    if (test.classicScript !== undefined) {
        // Indirect eval runs sloppy-mode code in the global scope, as a classic script does.
        (0, eval)(test.classicScript);
    } else {
        await import(test.module);
    }

    done();
}

const strictDirective = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(['"])use strict\1/;

// Browsers share top-level declarations between classic scripts. Indirect eval keeps
// lexical declarations, and every declaration of a strict script, local to that eval, so
// helpers from META scripts would be invisible to the test. Tuki has no global script
// evaluator, so the scripts run as one program, as Deno's WPT runner does. The program uses
// the test file's strictness.
function scriptProgram(scripts) {
    const test = scripts[scripts.length - 1];
    const prologue = strictDirective.test(test) ? "'use strict';\n" : 'void 0;\n';

    return prologue + scripts.join('\n;\n');
}

// Comprehensive measurement never installs API substitutes. Upstream .any.js
// sources run in an explicitly reported standalone shell projection, not a Worker.
export async function runWptComprehensive({ harnessSource, scripts, search }) {
    globalThis.self = globalThis;
    globalThis.GLOBAL = {
        isWindow: () => false,
        isWorker: () => false,
        isShadowRealm: () => false,
    };
    // The query is harness metadata for upstream variants. This is not a Location API.
    globalThis.location = { search };
    (0, eval)(harnessSource);
    setup({ explicit_done: true });

    const results = [];
    const keepAlive = setInterval(() => {}, 1000);
    add_result_callback((result) => {
        const record = { name: result.name, status: result.status, message: result.message };
        results.push(record);
        console.log('@@TUKI_WPT_SUBTEST@@' + JSON.stringify(record));
    });
    add_completion_callback((tests, status) => {
        clearInterval(keepAlive);
        console.log('@@TUKI_WPT_STATUS@@' + JSON.stringify({ status: status.status }));
        console.log('@@TUKI_TEST@@' + JSON.stringify({ type: 'start', count: tests.length }));
        for (let index = 0; index < results.length; index++) {
            const result = results[index];
            console.log(
                '@@TUKI_TEST@@' +
                    JSON.stringify({
                        type: 'result',
                        id: index,
                        name: result.name,
                        status: result.status === 0 ? 'pass' : 'fail',
                    }),
            );
        }
        console.log(
            '@@TUKI_TEST@@' +
                JSON.stringify({
                    type: 'complete',
                    count: tests.length,
                    selected: results.length,
                }),
        );
    });

    try {
        (0, eval)(scriptProgram(scripts));
        done();
    } catch (error) {
        clearInterval(keepAlive);
        console.log('@@TUKI_WPT_SETUP@@' + JSON.stringify({ name: error?.name }));
        throw error;
    }
}
