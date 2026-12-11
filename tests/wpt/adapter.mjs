// Use the official harness's shell environment. This does not emulate a browser global.
export async function runWpt(url, expectedFailures) {
    globalThis.self = globalThis;
    await import('./vendor/resources/testharness.js');
    setup({ explicit_done: true });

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
            // TIMEOUT and NOTRUN remain failures regardless of expectations.
            const outcome =
                reason &&
                (passed || (result.status === 1 && result.message.includes(expectation.includes)))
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
    await import(url);
    done();
}
