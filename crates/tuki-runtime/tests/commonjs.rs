#![cfg(feature = "standard")]

mod support;

use support::{Fixture, js_path, run};

async fn entry(fixture: &Fixture, name: &str, source: &str) {
    fixture
        .run_entry(&mut tuki_runtime::builder().build().unwrap(), name, source)
        .await
        .unwrap_or_else(|error| panic!("{name}: {error}"));
}

#[tokio::test]
async fn untyped_local_files_using_wrapper_variables_run_as_commonjs() {
    run(r#"
        equal(typeof module, 'object');
        equal(typeof require('node:fs').readFileSync, 'function');
        assert(this === module.exports, 'CommonJS this binding');
    "#)
    .await;
}

#[tokio::test]
async fn create_require_accepts_absolute_paths() {
    let fixture = Fixture::new();
    let base = fixture.write("lib/base.cjs", "");

    fixture.write("lib/value.cjs", "module.exports = 'value';");

    entry(
        &fixture,
        "main.mjs",
        &format!(
            r#"
            import {{ createRequire }} from 'node:module';

            const requireFromBase = createRequire({});

            equal(requireFromBase('./value.cjs'), 'value');
        "#,
            js_path(&base)
        ),
    )
    .await;
}

#[tokio::test]
async fn commonjs_entry_receives_node_wrapper_values() {
    let fixture = Fixture::new();

    entry(
        &fixture,
        "main.cjs",
        r#"
        assert(this === exports, 'this is exports');
        assert(module.exports === exports, 'module.exports is exports');
        assert(require.main === module, 'require.main is the entry module');
        assert(module.id === '.', module.id);
        assert(module.loaded === false, 'entry is still loading');
        equal(__filename, module.filename);
        assert(__filename.startsWith(__dirname), __dirname);
        equal(__filename.slice(__dirname.length + 1), 'main.cjs');
        assert(require.cache[__filename] === module, 'entry is cached');

        const keys = Object.keys(module).slice(0, 7).join(',');

        equal(keys, 'id,path,exports,filename,loaded,children,paths');
    "#,
    )
    .await;
}

#[tokio::test]
async fn require_caches_modules_and_releases_failed_entries() {
    let fixture = Fixture::new();

    fixture.write(
        "counter.cjs",
        r#"
        globalThis.loads = (globalThis.loads ?? 0) + 1;

        module.exports = { loads: globalThis.loads };
    "#,
    );
    fixture.write(
        "flaky.cjs",
        r#"
        globalThis.flakyAttempts = (globalThis.flakyAttempts ?? 0) + 1;

        if (globalThis.flakyAttempts === 1) {
            throw new Error('first attempt fails');
        }

        module.exports = 'loaded';
    "#,
    );

    entry(
        &fixture,
        "main.cjs",
        r#"
        const first = require('./counter.cjs');
        const second = require('././counter.cjs');

        assert(first === second, 'cached exports are shared');
        equal(globalThis.loads, 1);

        delete require.cache[require.resolve('./counter.cjs')];

        equal(require('./counter.cjs').loads, 2);

        let error;

        try {
            require('./flaky.cjs');
        } catch (caught) {
            error = caught;
        }

        equal(error.message, 'first attempt fails');
        assert(!(require.resolve('./flaky.cjs') in require.cache), 'failed module is evicted');
        equal(require('./flaky.cjs'), 'loaded');
    "#,
    )
    .await;
}

#[tokio::test]
async fn esm_imports_commonjs_default_named_and_namespace_exports() {
    let fixture = Fixture::new();

    fixture.write(
        "assignments.cjs",
        r#"
        const gamma = 3;

        exports.alpha = 1;
        module.exports.beta = 2;

        // Node only detects getters that return a binding or member expression.
        Object.defineProperty(exports, 'gamma', {
            enumerable: true,
            get() {
                return gamma;
            },
        });
    "#,
    );
    fixture.write(
        "object.cjs",
        r#"
        const value = 4;
        const quoted = 5;

        function helper() {
            return 'helper';
        }

        module.exports = {
            helper,
            value: value,
            'quoted-name': quoted,
        };
    "#,
    );
    fixture.write("reexport.cjs", "module.exports = require('./object.cjs');");
    fixture.write(
        "star.cjs",
        r#"
        function __exportStar(source, target) {
            for (const key in source) {
                target[key] = source[key];
            }
        }

        __exportStar(require('./assignments.cjs'), exports);
    "#,
    );
    fixture.write(
        "transpiled.cjs",
        r#"
        Object.defineProperty(exports, '__esModule', { value: true });

        exports.default = 'default value';
        exports.named = 'named value';
    "#,
    );

    entry(
        &fixture,
        "main.mjs",
        r#"
        import assignments, { alpha, beta, gamma } from './assignments.cjs';
        import * as objectNamespace from './object.cjs';
        import { helper, value } from './reexport.cjs';
        import { alpha as starred } from './star.cjs';
        import transpiled, { named } from './transpiled.cjs';

        equal(alpha, 1);
        equal(beta, 2);
        equal(gamma, 3);
        equal(assignments.alpha, 1);
        equal(helper(), 'helper');
        equal(value, 4);
        equal(objectNamespace['quoted-name'], 5);
        equal(objectNamespace['module.exports'], objectNamespace.default);
        equal(starred, 1);
        equal(transpiled.default, 'default value');
        equal(named, 'named value');
    "#,
    )
    .await;
}

#[tokio::test]
async fn require_of_esm_returns_the_module_namespace() {
    let fixture = Fixture::new();

    fixture.write(
        "live.mjs",
        r#"
        export let count = 0;

        export function increment() {
            count += 1;
        }
    "#,
    );
    fixture.write("default.mjs", "export default 'value';");
    fixture.write(
        "interop.mjs",
        r#"
        export const __esModule = false;

        export default 'interop';
    "#,
    );

    entry(
        &fixture,
        "main.cjs",
        r#"
        const live = require('./live.mjs');

        live.increment();
        equal(live.count, 1);
        equal(Object.prototype.toString.call(live), '[object Module]');

        const withDefault = require('./default.mjs');

        equal(withDefault.default, 'value');
        equal(withDefault.__esModule, true);
        equal(require('./interop.mjs').__esModule, false);

        module.exports = import('./live.mjs').then((namespace) => {
            assert(namespace === live, 'require and import share a namespace');
        });
    "#,
    )
    .await;
}

#[tokio::test]
async fn require_rejects_top_level_await_before_running_side_effects() {
    let fixture = Fixture::new();

    fixture.write(
        "dependency.mjs",
        r#"
        globalThis.dependencyRan = true;

        export const ready = true;
    "#,
    );
    fixture.write(
        "async.mjs",
        r#"
        import './dependency.mjs';

        globalThis.asyncRan = true;

        await Promise.resolve();

        export const value = 'async';
    "#,
    );

    entry(
        &fixture,
        "main.cjs",
        r#"
        let error;

        try {
            require('./async.mjs');
        } catch (caught) {
            error = caught;
        }

        equal(error.code, 'ERR_REQUIRE_ASYNC_MODULE');
        equal(globalThis.dependencyRan, undefined);
        equal(globalThis.asyncRan, undefined);

        import('./async.mjs').then((namespace) => {
            equal(namespace.value, 'async');
            equal(globalThis.dependencyRan, true);
        });
    "#,
    )
    .await;
}

#[tokio::test]
async fn require_rejects_esm_that_is_still_evaluating() {
    let fixture = Fixture::new();

    fixture.write(
        "bridge.cjs",
        r#"
        let error;

        try {
            require('./main.mjs');
        } catch (caught) {
            error = caught;
        }

        module.exports = error.code;
    "#,
    );

    entry(
        &fixture,
        "main.mjs",
        r#"
        import code from './bridge.cjs';

        equal(code, 'ERR_REQUIRE_CYCLE_MODULE');
    "#,
    )
    .await;
}

#[tokio::test]
async fn commonjs_cycles_observe_partial_exports() {
    let fixture = Fixture::new();

    fixture.write(
        "a.cjs",
        r#"
        exports.early = 'a';

        const b = require('./b.cjs');

        exports.seenByA = b.partial;
        exports.done = true;
    "#,
    );
    fixture.write(
        "b.cjs",
        r#"
        const a = require('./a.cjs');

        exports.partial = a.early + ':' + String(a.done);
    "#,
    );

    entry(
        &fixture,
        "main.cjs",
        r#"
        const a = require('./a.cjs');

        equal(a.seenByA, 'a:undefined');
        equal(a.done, true);
    "#,
    )
    .await;
}

#[tokio::test]
async fn esm_can_use_a_module_local_require() {
    let fixture = Fixture::new();

    fixture.write("nested/value.cjs", "module.exports = 'nested';");
    fixture.write(
        "nested/reader.mjs",
        r#"
        export function read() {
            return require('./value.cjs');
        }
    "#,
    );
    fixture.write(
        "shadowed.mjs",
        r#"
        const require = () => 'local';

        export default require('./missing.cjs');
    "#,
    );

    entry(
        &fixture,
        "main.mjs",
        r#"
        import { read } from './nested/reader.mjs';
        import shadowed from './shadowed.mjs';

        equal(read(), 'nested');
        equal(shadowed, 'local');
        equal(require('./nested/value.cjs'), 'nested');
        equal(typeof globalThis.require, 'undefined');
    "#,
    )
    .await;
}

#[tokio::test]
async fn commonjs_can_import_dynamically() {
    let fixture = Fixture::new();

    fixture.write("target.mjs", "export const value = 'dynamic';");

    entry(
        &fixture,
        "main.cjs",
        r#"
        import('./target.mjs').then((namespace) => {
            equal(namespace.value, 'dynamic');
        });
    "#,
    )
    .await;
}

#[tokio::test]
async fn json_modules_share_one_parsed_value() {
    let fixture = Fixture::new();

    fixture.write("data.json", r#"{ "items": [1, 2, 3] }"#);

    entry(
        &fixture,
        "main.mjs",
        r#"
        import data from './data.json' with { type: 'json' };

        const required = require('./data.json');

        assert(required === data, 'require and import share JSON');
        equal(required.items.length, 3);
    "#,
    )
    .await;
}

#[tokio::test]
async fn node_module_exposes_create_require_and_builtin_queries() {
    let fixture = Fixture::new();

    fixture.write("lib/value.cjs", "module.exports = 'from lib';");

    entry(
        &fixture,
        "main.mjs",
        r#"
        import Module, { builtinModules, createRequire, isBuiltin } from 'node:module';
        import * as fs from 'node:fs';

        const requireFromLib = createRequire(import.meta.url.replace(/main\.mjs$/, 'lib/'));

        equal(requireFromLib('./value.cjs'), 'from lib');
        assert(requireFromLib.resolve('./value.cjs').endsWith('value.cjs'), 'resolve path');
        equal(requireFromLib.resolve.paths('node:fs'), null);
        assert(Array.isArray(requireFromLib.resolve.paths('./value.cjs')), 'relative paths');
        // Built-ins without a default export are required as their namespace.
        assert(requireFromLib('node:fs') === fs, 'builtins share exports');

        assert(builtinModules.includes('fs'), 'fs is listed');
        assert(isBuiltin('node:fs'), 'node:fs is builtin');
        assert(isBuiltin('fs'), 'fs is builtin');
        assert(!isBuiltin('tuki:core/commonjs'), 'private modules are not builtins');
        assert(Module.createRequire === createRequire, 'Module statics');
    "#,
    )
    .await;
}

#[tokio::test]
async fn require_reports_node_error_codes() {
    let fixture = Fixture::new();

    fixture.write("component.jsx", "module.exports = 1;");
    fixture.write("addon.node", "");

    entry(
        &fixture,
        "main.cjs",
        r#"
        function codeOf(operation) {
            try {
                operation();
            } catch (error) {
                return error.code;
            }

            return 'no error';
        }

        equal(codeOf(() => require('./missing.cjs')), 'MODULE_NOT_FOUND');
        equal(codeOf(() => require('missing-package')), 'MODULE_NOT_FOUND');
        equal(codeOf(() => require(1)), 'ERR_INVALID_ARG_TYPE');
        equal(codeOf(() => require('')), 'ERR_INVALID_ARG_VALUE');
        equal(codeOf(() => require('./component.jsx')), 'ERR_UNKNOWN_FILE_EXTENSION');
        equal(codeOf(() => require('./addon.node')), 'ERR_DLOPEN_DISABLED');
        equal(codeOf(() => require('tuki:core/commonjs')), 'ERR_ACCESS_DENIED');
    "#,
    )
    .await;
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
async fn commonjs_stack_positions_match_the_original_source() {
    let fixture = Fixture::new();

    let path = fixture.write("first-line.cjs", "throw new Error('first line');\n");
    let error = tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main_module(path.to_str().unwrap())
        .await
        .unwrap_err()
        .to_string();

    assert!(error.contains("first-line.cjs:1:"), "{error}");
    assert!(!error.contains("first-line.cjs:2:"), "{error}");

    let path = fixture.write(
        "later-line.cjs",
        "#!/usr/bin/env tuki\n\nfunction fail() {\n    throw new Error('later');\n}\n\nfail();\n",
    );
    let error = tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main_module(path.to_str().unwrap())
        .await
        .unwrap_err()
        .to_string();

    assert!(error.contains("later-line.cjs:4:"), "{error}");
}

#[cfg(feature = "typescript")]
#[tokio::test]
async fn typescript_commonjs_supports_import_equals_and_export_assignment() {
    let fixture = Fixture::new();

    fixture.write(
        "values.cts",
        r#"
        import fs = require('node:fs');

        const readFile: typeof fs.readFileSync = fs.readFileSync;

        function fail(): never {
            throw new Error('typed failure');
        }

        // Named exports are detected from an object literal, as in Node.
        export = { readFile, fail };
    "#,
    );

    entry(
        &fixture,
        "main.mjs",
        r#"
        import { readFileSync } from 'node:fs';
        import values, { readFile } from './values.cts';

        equal(readFile, readFileSync);
        equal(values.readFile, readFile);

        try {
            values.fail();
        } catch (error) {
            assert(error.stack.includes('values.cts:7:'), error.stack);
        }
    "#,
    )
    .await;
}

#[cfg(not(feature = "typescript"))]
#[tokio::test]
async fn javascript_only_builds_reject_typescript_commonjs_clearly() {
    let fixture = Fixture::new();

    fixture.write("values.cts", "export = { value: 1 };");

    entry(
        &fixture,
        "main.cjs",
        r#"
        let error;

        try {
            require('./values.cts');
        } catch (caught) {
            error = caught;
        }

        assert(error.message.includes('typescript feature'), error.message);
    "#,
    )
    .await;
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

#[tokio::test]
async fn stacks_hide_commonjs_loader_frames_but_custom_hooks_receive_them() {
    let fixture = Fixture::new();

    fixture.write(
        "lib.cjs",
        "exports.fail = function fail() {\n    throw new Error('inner');\n};\n",
    );
    fixture.write("load.cjs", "throw new Error('at load');\n");

    entry(
        &fixture,
        "main.cjs",
        r#"
        const { fail } = require('./lib.cjs');

        // A frame whose caller falls past the limit cannot be classified.
        Error.stackTraceLimit = 50;

        function caller() {
            fail();
        }

        function stackOf(operation) {
            try {
                operation();
            } catch (error) {
                return error.stack;
            }
        }

        const nested = stackOf(caller);
        const atLoad = stackOf(() => require('./load.cjs'));
        const missing = stackOf(() => require('./missing.cjs'));

        for (const stack of [nested, atLoad, missing]) {
            assert(!stack.includes('commonjs'), stack);
            assert(!stack.includes('(native)'), stack);
        }

        const lines = nested.trim().split('\n');

        equal(lines.length, 4);
        assert(lines[0].includes('at fail (') && lines[0].includes('lib.cjs:2:'), nested);
        assert(lines[1].includes('at caller (') && lines[1].includes('main.cjs:'), nested);
        assert(lines[2].includes('at stackOf ('), nested);
        assert(lines[3].includes('main.cjs:'), nested);
        assert(atLoad.includes('load.cjs:1:'), atLoad);

        // Other native frames stay visible.
        const native = stackOf(() => [1].map(() => fail()));

        assert(native.includes('at map (native)'), native);

        Error.prepareStackTrace = (_, sites) => {
            return sites.map((site) => site.getFileName()).join('\n');
        };

        const raw = stackOf(() => require('./load.cjs'));

        Error.prepareStackTrace = undefined;

        assert(raw.includes('tuki:core/commonjs'), raw);
    "#,
    )
    .await;
}
