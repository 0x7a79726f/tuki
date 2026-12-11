#![cfg(feature = "standard")]

mod support;

use support::Fixture;

async fn entry(fixture: &Fixture, name: &str, source: &str) {
    fixture
        .run_entry(&mut tuki_runtime::builder().build().unwrap(), name, source)
        .await
        .unwrap_or_else(|error| panic!("{name}: {error}"));
}

#[tokio::test]
async fn runtimes_keep_independent_commonjs_caches() {
    let fixture = Fixture::new();

    fixture.write(
        "state.cjs",
        r#"
        globalThis.instances = (globalThis.instances ?? 0) + 1;

        module.exports = { instances: globalThis.instances };
    "#,
    );

    let source = r#"
        equal(require('./state.cjs').instances, 1);
        equal(require('./state.cjs').instances, 1);
    "#;

    entry(&fixture, "first.cjs", source).await;
    entry(&fixture, "second.cjs", source).await;
}

#[tokio::test]
async fn repeated_require_of_esm_does_not_retain_a_probe_per_call() {
    let fixture = Fixture::new();

    fixture.write("named.mjs", "export const value = 1;");
    fixture.write("default.mjs", "export default 1;");
    fixture.write("throws.mjs", "throw new Error('evaluation failed');");
    fixture.write("async.mjs", "await 0;\nexport const value = 1;");
    fixture.write("plain.cjs", "module.exports = 1;");

    // Every repeated require() also leaves a child Module behind, as in Node. A plain
    // CommonJS file measures that baseline. A retained probe adds more than 1 KB per call.
    entry(
        &fixture,
        "main.cjs",
        r#"
        const rounds = 500;

        function growth(specifier) {
            const filename = require.resolve(specifier);

            function once() {
                try {
                    require(filename);
                } catch {}

                delete require.cache[filename];
            }

            once();

            const before = process.memoryUsage().heapUsed;

            for (let index = 0; index < rounds; index++) {
                once();
            }

            return (process.memoryUsage().heapUsed - before) / rounds;
        }

        const baseline = growth('./plain.cjs');

        for (const specifier of ['./named.mjs', './default.mjs', './throws.mjs', './async.mjs']) {
            const extra = growth(specifier) - baseline;

            assert(extra < 512, `${specifier} retains ${extra} bytes per require()`);
        }

        let first;
        let second;

        try {
            require('./throws.mjs');
        } catch (error) {
            first = error;
        }

        try {
            require('./throws.mjs');
        } catch (error) {
            second = error;
        }

        assert(first === second, 'a failed evaluation rethrows the original error');
    "#,
    )
    .await;
}
