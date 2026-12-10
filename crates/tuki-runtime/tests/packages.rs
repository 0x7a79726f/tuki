#![cfg(feature = "standard")]

mod support;

use support::{Fixture, js_path, run};
use tuki_core::module_loader::{identity::source_identity, resolver::ResolveMode};

fn package(fixture: &Fixture, name: &str, config: &str, source: &str) {
    fixture.write(&format!("node_modules/{name}/package.json"), config);
    fixture.write(&format!("node_modules/{name}/index.js"), source);
}

#[tokio::test]
async fn packages_scopes_nested_dependencies_subpaths_and_conditions() {
    let fixture = Fixture::new();

    package(
        &fixture,
        "basic",
        r###"{ "name": "basic", "type": "module", "exports": "./index.js" }"###,
        "export const value = 42;",
    );
    package(
        &fixture,
        "@scope/pkg",
        r###"{ "type": "module", "exports": { "./feature": "./index.js" } }"###,
        "export const scoped = true;",
    );
    package(
        &fixture,
        "outer",
        r###"{ "type": "module", "main": "index.js" }"###,
        r###"
            import { nested } from 'inner';

            export { nested };
        "###,
    );
    fixture.write(
        "node_modules/outer/node_modules/inner/package.json",
        r###"{ "type": "module" }"###,
    );
    fixture.write(
        "node_modules/outer/node_modules/inner/index.js",
        "export const nested = 'inner';",
    );
    fixture.write(
        "node_modules/conditions/package.json",
        r###"
        {
            "type": "module",
            "exports": {
                "import": "./import.mjs",
                "require": "./require.cjs",
                "default": "./default.mjs"
            }
        }
    "###,
    );
    fixture.write(
        "node_modules/conditions/import.mjs",
        "export default 'import';",
    );
    fixture.write(
        "node_modules/conditions/require.cjs",
        "module.exports = 'require';",
    );
    fixture.write(
        "node_modules/conditions/default.mjs",
        "export default 'default';",
    );

    let mut runtime = tuki_runtime::builder().build().unwrap();

    fixture
        .run(
            &mut runtime,
            r###"
        import { value } from 'basic';
        import { scoped } from '@scope/pkg/feature';
        import { nested } from 'outer';
        import condition from 'conditions';

        equal(value, 42);
        equal(scoped, true);
        equal(nested, 'inner');
        equal(condition, 'import');
        equal((await import('basic')).value, value);
    "###,
        )
        .await
        .unwrap();

    let base = source_identity(fixture.path("main.js").to_str().unwrap(), true).unwrap();
    let required = runtime
        .resolve_module(&base, "conditions", ResolveMode::Require)
        .unwrap();

    assert!(required.ends_with("/require.cjs"), "{required}");
}

#[tokio::test]
async fn self_references_imports_patterns_and_ordered_conditions() {
    let fixture = Fixture::new();

    fixture.write(
        "package.json",
        r###"
        {
            "name": "self",
            "type": "module",
            "exports": { "./*": "./lib/*.mjs" },
            "imports": {
                "#value": "./lib/value.mjs",
                "#pattern/*": "./lib/*.mjs",
                "#buffer": "node:buffer"
            }
        }
    "###,
    );
    fixture.write("lib/value.mjs", "export default 7;");
    package(
        &fixture,
        "ordered",
        r###"
        {
            "type": "module",
            "exports": {
                "default": "./index.js",
                "import": "./unused.js"
            }
        }
    "###,
        "export default 'first';",
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r###"
        import self from 'self/value';
        import value from '#value';
        import patterned from '#pattern/value';
        import first from 'ordered';
        import { Buffer } from '#buffer';

        equal(self, 7);
        equal(value, self);
        equal(patterned, self);
        equal(first, 'first');
        equal(Buffer.from('ok').toString(), 'ok');
    "###,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn legacy_main_and_require_extension_and_directory_rules() {
    let fixture = Fixture::new();

    package(
        &fixture,
        "legacy",
        r###"{ "type": "module", "main": "lib/start" }"###,
        "",
    );
    fixture.write(
        "node_modules/legacy/lib/start.js",
        "export default 'legacy';",
    );
    fixture.write("relative.js", "export default 1;");
    fixture.write("directory/index.js", "export default 2;");

    let mut runtime = tuki_runtime::builder().build().unwrap();

    fixture
        .run(
            &mut runtime,
            r###"
        import legacy from 'legacy';

        equal(legacy, 'legacy');

        for (const [specifier, code] of [
            ['./relative', 'ERR_MODULE_NOT_FOUND'],
            ['./directory', 'ERR_UNSUPPORTED_DIR_IMPORT'],
        ]) {
            let caught;

            try {
                await import(specifier);
            } catch (error) {
                caught = error;
            }

            equal(caught.code, code);
        }
    "###,
        )
        .await
        .unwrap();

    let base = source_identity(fixture.path("main.js").to_str().unwrap(), true).unwrap();

    for (request, suffix) in [
        ("./relative", "/relative.js"),
        ("./directory", "/directory/index.js"),
    ] {
        let resolved = runtime
            .resolve_module(&base, request, ResolveMode::Require)
            .unwrap();

        assert!(resolved.ends_with(suffix), "{resolved}");
    }
}

#[tokio::test]
async fn package_failures_retain_node_error_codes() {
    let fixture = Fixture::new();

    package(
        &fixture,
        "restricted",
        r###"{ "exports": "./index.js", "type": "module" }"###,
        "export default 1;",
    );
    fixture.write("node_modules/invalid/package.json", "{ invalid JSON");
    fixture.write(
        "node_modules/target/package.json",
        r###"{ "exports": "../escape.js" }"###,
    );
    fixture.write(
        "package.json",
        r###"{ "imports": { "#known": "./known.mjs" } }"###,
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r###"
        for (const [specifier, code] of [
            ['not-installed', 'ERR_MODULE_NOT_FOUND'],
            ['restricted/index.js', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
            ['invalid', 'ERR_INVALID_PACKAGE_CONFIG'],
            ['target', 'ERR_INVALID_PACKAGE_TARGET'],
            ['#absent', 'ERR_PACKAGE_IMPORT_NOT_DEFINED'],
            ['#', 'ERR_INVALID_MODULE_SPECIFIER'],
        ]) {
            let caught;

            try {
                await import(specifier);
            } catch (error) {
                caught = error;
            }

            assert(caught, specifier);
            equal(caught.code, code);
            assert(caught.message.includes(specifier), caught.message);
            assert(caught.message.includes('main.js'), caught.message);
        }
    "###,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn package_types_explicit_extensions_and_ambiguous_dependencies() {
    #[derive(Clone, Copy, Debug)]
    enum Expected {
        Esm,
        CommonJs,
        SyntaxError,
    }

    for (name, extension, config, source, expected) in [
        (
            "module",
            "js",
            r###"{ "type": "module" }"###,
            "export default 1;",
            Expected::Esm,
        ),
        (
            "commonjs",
            "js",
            r###"{ "type": "commonjs" }"###,
            "export default 1;",
            Expected::SyntaxError,
        ),
        (
            "typed-commonjs",
            "js",
            r###"{ "type": "commonjs" }"###,
            "module.exports = 1;",
            Expected::CommonJs,
        ),
        (
            "explicit-esm",
            "mjs",
            r###"{ "type": "commonjs" }"###,
            "export default 1;",
            Expected::Esm,
        ),
        (
            "explicit-cjs",
            "cjs",
            r###"{ "type": "module" }"###,
            "export default 1;",
            Expected::SyntaxError,
        ),
        (
            "detected-esm",
            "js",
            "{}",
            "export default 1;",
            Expected::Esm,
        ),
        (
            "detected-cjs",
            "js",
            "{}",
            "globalThis.detectedCommonJs = true;",
            Expected::CommonJs,
        ),
        (
            "detected-await",
            "js",
            "{}",
            "await Promise.resolve();",
            Expected::Esm,
        ),
        (
            "detected-meta",
            "js",
            "{}",
            "void import.meta.url;",
            Expected::Esm,
        ),
        (
            "detected-wrapper",
            "js",
            "{}",
            "const require = 1;",
            Expected::Esm,
        ),
        (
            "dynamic-cjs",
            "js",
            "{}",
            "module.exports = () => import('./side-effect.mjs');",
            Expected::CommonJs,
        ),
    ] {
        let fixture = Fixture::new();

        fixture.write(&format!("node_modules/{name}/package.json"), config);
        fixture.write(&format!("node_modules/{name}/index.{extension}"), source);

        let specifier = format!("{name}/index.{extension}");
        let source = match expected {
            Expected::Esm | Expected::CommonJs => {
                let expected_format = match expected {
                    Expected::Esm => "esm",
                    _ => "commonjs",
                };

                format!(
                    r#"
                        const namespace = await import('{specifier}');
                        const format = 'module.exports' in namespace ? 'commonjs' : 'esm';

                        assert(format === '{expected_format}', format);
                    "#
                )
            }
            Expected::SyntaxError => format!(
                r#"
                    let error;

                    try {{
                        await import('{specifier}');
                    }} catch (caught) {{
                        error = caught;
                    }}

                    assert(error instanceof SyntaxError, String(error));
                "#
            ),
        };

        fixture
            .run(&mut tuki_runtime::builder().build().unwrap(), &source)
            .await
            .unwrap_or_else(|error| panic!("{name}: {error}"));
    }
}

#[tokio::test]
async fn nearest_package_boundary_overrides_ancestor_type() {
    let fixture = Fixture::new();

    fixture.write("package.json", r###"{ "type": "commonjs" }"###);
    fixture.write("nested/package.json", r###"{ "type": "module" }"###);
    fixture.write("nested/module.js", "export default 42;");
    let main = fixture.write(
        "main.mjs",
        r###"
        import value from './nested/module.js';

        if (value !== 42) throw new Error('Wrong package scope');
    "###,
    );

    tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main_module(main.to_str().unwrap())
        .await
        .unwrap();
}

#[tokio::test]
async fn json_modules_are_data_with_one_default_export_and_stable_identity() {
    let fixture = Fixture::new();

    fixture.write(
        "config.json",
        "\u{feff}{ \"answer\": 42, \"__proto__\": { \"data\": true } }",
    );
    package(
        &fixture,
        "json",
        r###"{ "exports": { "./config": "./config.json" } }"###,
        "",
    );
    fixture.write(
        "node_modules/json/config.json",
        r###"{ "package": true }"###,
    );
    fixture.write("malformed.json", "{ invalid JSON");
    fixture.write(
        "not-code.json",
        r###"{ "text": "globalThis.executed = true;" }"###,
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r###"
        import config from './config.json' with { type: 'json' };
        import packageConfig from 'json/config' with { type: 'json' };

        const namespace = await import('./config.json', { with: { type: 'json' } });
        const data = await import('./not-code.json', { with: { type: 'json' } });

        equal(namespace.default, config);
        equal(Object.keys(namespace).join(','), 'default');
        equal(config.answer, 42);
        equal(config.__proto__.data, true);
        equal(Object.getPrototypeOf(config), Object.prototype);
        equal(packageConfig.package, true);
        equal(globalThis.executed, undefined);
        equal(typeof data.default.text, 'string');

        let malformed;

        try {
            await import('./malformed.json', { with: { type: 'json' } });
        } catch (error) {
            malformed = error;
        }

        assert(malformed instanceof SyntaxError);
        assert(malformed.message.includes('malformed.json'), malformed.message);
    "###,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn attributes_are_checked_before_cached_modules_and_on_static_imports() {
    let fixture = Fixture::new();

    fixture.write("config.json", "{}");
    fixture.write("module.mjs", "export default true;");

    fixture.run(&mut tuki_runtime::builder().build().unwrap(), r###"
        await import('./config.json', { with: { type: 'json' } });
        await import('./module.mjs');

        for (const [specifier, options, code] of [
            ['./config.json', undefined, 'ERR_IMPORT_ATTRIBUTE_MISSING'],
            ['./config.json', { with: { type: 'text' } }, 'ERR_IMPORT_ATTRIBUTE_UNSUPPORTED'],
            ['./config.json', { with: { type: 'json', extra: 'x' } }, 'ERR_IMPORT_ATTRIBUTE_UNSUPPORTED'],
            ['./module.mjs', { with: { type: 'json' } }, 'ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE'],
            ['./module.mjs', { with: { extra: 'x' } }, 'ERR_IMPORT_ATTRIBUTE_UNSUPPORTED'],
        ]) {
            let caught;

            try {
                await import(specifier, options);
            } catch (error) {
                caught = error;
            }

            equal(caught.code, code);
        }
    "###).await.unwrap();

    for (source, code) in [
        ("import './config.json';", "ERR_IMPORT_ATTRIBUTE_MISSING"),
        (
            "import './module.mjs' with { type: 'json' };",
            "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE",
        ),
        (
            "import './config.json' with { type: 'json', extra: 'x' };",
            "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED",
        ),
    ] {
        let error = fixture
            .run(&mut tuki_runtime::builder().build().unwrap(), source)
            .await
            .unwrap_err()
            .to_string();

        assert!(error.contains(code), "{error}");
    }
}

#[tokio::test]
async fn file_urls_queries_fragments_and_encoded_filenames_keep_correct_identities() {
    let fixture = Fixture::new();
    let file = fixture.write(
        "space ü #?.mjs",
        r###"
        globalThis.evaluations = (globalThis.evaluations || 0) + 1;

        export const instance = {};
        export const url = import.meta.url;
    "###,
    );
    let url = source_identity(file.to_str().unwrap(), true).unwrap();

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            &format!(
                r###"
        const url = {};
        const first = await import(url);
        const same = await import('./space%20%C3%BC%20%23%3F.mjs');
        const queried = await import(url + '?version=1');
        const queriedAgain = await import(url + '?version=1');
        const fragmented = await import(url + '#fragment');

        equal(first.instance, same.instance);
        equal(queried.instance, queriedAgain.instance);
        assert(first.instance !== queried.instance);
        assert(first.instance !== fragmented.instance);
        equal(globalThis.evaluations, 3);
        equal(first.url, url);
        equal(queried.url, url + '?version=1');

        for (const invalid of ['file:///tmp/encoded%2fpath.js', 'file://wrong-host/x.mjs']) {{
            let caught;

            try {{
                await import(invalid);
            }} catch (error) {{
                caught = error;
            }}

            assert(caught instanceof Error);
        }}
    "###,
                js_path(std::path::Path::new(&url))
            ),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn metadata_resolution_is_relative_does_not_evaluate_and_accepts_missing_files() {
    let fixture = Fixture::new();

    package(
        &fixture,
        "metadata",
        r###"{ "exports": "./index.js", "type": "module" }"###,
        "throw new Error('Must not evaluate');",
    );
    fixture.write(
        "nested/module.mjs",
        r###"
        export const url = import.meta.url;
        export const missing = import.meta.resolve('./absent.mjs');
        export const directory = import.meta.resolve('./directory');
        export const trailing = import.meta.resolve('./directory/');
        export const dependency = import.meta.resolve('metadata');
        export const builtin = import.meta.resolve('buffer');
    "###,
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r###"
        import { url, missing, directory, trailing, dependency, builtin } from './nested/module.mjs';

        assert(url.endsWith('/nested/module.mjs'), url);
        equal(missing, url.replace('module.mjs', 'absent.mjs'));
        equal(directory, url.replace('module.mjs', 'directory'));
        equal(trailing, directory + '/');
        assert(dependency.endsWith('/node_modules/metadata/index.js'), dependency);
        equal(builtin, 'node:buffer');
    "###,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn entrypoint_identity_and_in_memory_filesystem_origins_share_resolution() {
    let fixture = Fixture::new();
    let path = fixture.path("entry.mjs");

    fixture.write(
        "entry.mjs",
        r###"
        globalThis.entryEvaluations = (globalThis.entryEvaluations || 0) + 1;

        export const value = 42;

        queueMicrotask(async () => {
            const self = await import(import.meta.url);

            if (globalThis.entryEvaluations !== 1) throw new Error('Entrypoint loaded twice');
            if (self.value !== 42) throw new Error('Wrong self import');
        });
    "###,
    );

    tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main_module(path.to_str().unwrap())
        .await
        .unwrap();

    package(
        &fixture,
        "memory",
        r###"{ "type": "module" }"###,
        "export default 9;",
    );
    let origin = fixture.path("does-not-exist.mjs");

    tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main(
            r###"
        import value from 'memory';

        if (value !== 9) throw new Error('Wrong memory origin');
    "###,
            Some(origin.to_str().unwrap()),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn builtins_and_private_access_take_precedence_over_packages_and_import_maps() {
    let fixture = Fixture::new();

    package(
        &fixture,
        "buffer",
        r###"{ "type": "module" }"###,
        "throw new Error('Wrong buffer');",
    );
    fixture.write(
        "package.json",
        r###"
        {
            "imports": {
                "#private": "tuki:encoding/ops",
                "#node-private": "node:fs"
            }
        }
    "###,
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r###"
        import { Buffer } from 'buffer';

        equal(Buffer.from('ok').toString(), 'ok');

        for (const specifier of [
            'tuki:core/primordials',
            'tuki:encoding/ops',
            '#private',
            'tuki:missing',
            'node:missing',
        ]) {
            let failed = false;

            try {
                await import(specifier);
            } catch {
                failed = true;
            }

            assert(failed, specifier);

            try {
                import.meta.resolve(specifier);
                throw new Error('Private metadata resolution succeeded');
            } catch (error) {
                assert(error.message !== 'Private metadata resolution succeeded');
            }
        }
    "###,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn package_configuration_and_modules_are_independent_between_runtimes() {
    let fixture = Fixture::new();

    package(
        &fixture,
        "isolated",
        r###"{ "type": "module" }"###,
        r###"
        globalThis.loads = (globalThis.loads || 0) + 1;

        export default globalThis.loads;
    "###,
    );

    for _ in 0..2 {
        fixture
            .run(
                &mut tuki_runtime::builder().build().unwrap(),
                r###"
            import count from 'isolated';

            equal(count, 1);
        "###,
            )
            .await
            .unwrap();
    }

    let mut minimal = tuki_core::Tuki::builder().build().unwrap();
    let origin = fixture.path("memory.mjs");
    let error = minimal
        .execute_main("import 'isolated';", Some(origin.to_str().unwrap()))
        .await
        .unwrap_err()
        .to_string();

    assert!(error.contains("disabled"), "{error}");

    fixture.write("relative.mjs", "export default true;");
    minimal
        .execute_main("import './relative.mjs';", Some(origin.to_str().unwrap()))
        .await
        .unwrap();
}

// Creating symlinks on Windows requires developer mode or elevated privileges.
#[cfg(unix)]
#[tokio::test]
async fn pnpm_symlinks_use_real_paths_for_identity_and_dependency_lookup() {
    use std::os::unix::fs::symlink;

    let fixture = Fixture::new();

    fixture.write(
        "node_modules/.pnpm/a@1/node_modules/a/package.json",
        r###"{ "type": "module" }"###,
    );
    fixture.write(
        "node_modules/.pnpm/a@1/node_modules/a/index.js",
        r###"
        import value from 'b';

        export { value };
        export const identity = {};
    "###,
    );
    fixture.write(
        "node_modules/.pnpm/b@1/node_modules/b/package.json",
        r###"{ "type": "module" }"###,
    );
    fixture.write(
        "node_modules/.pnpm/b@1/node_modules/b/index.js",
        "export default 123;",
    );
    symlink(".pnpm/a@1/node_modules/a", fixture.path("node_modules/a")).unwrap();
    symlink(
        "../../b@1/node_modules/b",
        fixture.path("node_modules/.pnpm/a@1/node_modules/b"),
    )
    .unwrap();
    symlink(
        ".pnpm/a@1/node_modules/a",
        fixture.path("node_modules/alias"),
    )
    .unwrap();

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r###"
        import { value, identity } from 'a';
        import { identity as alias } from 'alias';
        import { identity as path } from './node_modules/a/index.js';

        equal(value, 123);
        equal(identity, alias);
        equal(identity, path);
        equal((await import('a')).identity, identity);
    "###,
        )
        .await
        .unwrap();
}

#[cfg(feature = "typescript")]
#[tokio::test]
async fn typescript_packages_preserve_import_attributes_formats_and_source_maps() {
    let fixture = Fixture::new();

    fixture.write(
        "node_modules/typed/package.json",
        r###"{ "type": "module", "exports": "./index.ts" }"###,
    );
    fixture.write("node_modules/typed/config.json", r###"{ "value": 42 }"###);
    fixture.write(
        "node_modules/typed/index.ts",
        r###"
        import config from './config.json' with { type: 'json' };

        export const value: number = config.value;

        export function fail(): never {
            throw new Error('mapped package error');
        }
    "###,
    );
    let main = fixture.write(
        "entry.ts",
        r###"
        import { value, fail } from 'typed';

        if (value !== 42) throw new Error('Wrong TypeScript value');

        try {
            fail();
        } catch (error) {
            if (!error.stack.includes('typed/index.ts:7:')) throw error;
        }
    "###,
    );

    tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main_module(main.to_str().unwrap())
        .await
        .unwrap();

    fixture.write(
        "node_modules/common/package.json",
        r###"{ "type": "commonjs", "exports": "./index.ts" }"###,
    );
    fixture.write(
        "node_modules/common/index.ts",
        "const value: number = 1;\n\nexport = { value };",
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r###"
        const common = await import('common');

        equal(common.default.value, 1);
        equal(common.value, 1);
        equal(common['module.exports'], common.default);
    "###,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn anonymous_memory_metadata_has_an_explicit_non_file_identity() {
    run(r###"
        equal(typeof import.meta.resolve, 'function');
    "###)
    .await;

    tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main(
            r###"
        if (import.meta.url !== 'tuki:main') throw new Error('Wrong anonymous identity');
        if (typeof import.meta.resolve !== 'function') throw new Error('Missing resolver');
    "###,
            None,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn package_subpaths_and_export_targets_do_not_search_extensions_or_indexes() {
    let fixture = Fixture::new();

    package(
        &fixture,
        "legacy-subpaths",
        r#"{ "type": "module" }"#,
        "export default true;",
    );
    fixture.write(
        "node_modules/legacy-subpaths/feature.js",
        "export default true;",
    );
    fixture.write(
        "node_modules/legacy-subpaths/directory/index.js",
        "export default true;",
    );
    fixture.write(
        "node_modules/exports/package.json",
        r#"
        {
            "exports": {
                "./missing-extension": "./feature",
                "./directory": "./directory"
            }
        }
    "#,
    );
    fixture.write(
        "node_modules/root-export/package.json",
        r#"{ "exports": "./feature" }"#,
    );
    fixture.write(
        "node_modules/root-export/feature.js",
        "export default true;",
    );
    fixture.write("node_modules/exports/feature.js", "export default true;");
    fixture.write(
        "node_modules/exports/directory/index.js",
        "export default true;",
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
        for (const specifier of [
            'legacy-subpaths/feature',
            'legacy-subpaths/directory',
            'root-export',
            'exports/missing-extension',
            'exports/directory',
        ]) {
            let caught;

            try {
                await import(specifier);
            } catch (error) {
                caught = error;
            }

            assert(caught, specifier + ' incorrectly searched extensions or indexes');
        }
    "#,
        )
        .await
        .unwrap();
}

#[test]
#[ignore = "requires Node.js on PATH; run explicitly for differential compatibility checks"]
fn require_resolution_matches_node_without_executing_commonjs() {
    use std::process::Command;

    let fixture = Fixture::new();

    package(
        &fixture,
        "dual",
        r#"
        {
            "exports": {
                "import": "./index.js",
                "require": "./require.cjs"
            }
        }
    "#,
        "export default true;",
    );
    fixture.write(
        "node_modules/dual/require.cjs",
        "throw new Error('Must not execute');",
    );
    fixture.write("plain.js", "throw new Error('Must not execute');");
    fixture.write(
        "node_modules/inexact/package.json",
        r#"{ "exports": "./entry" }"#,
    );
    fixture.write(
        "node_modules/inexact/entry.js",
        "throw new Error('Must not execute');",
    );
    fixture.write("directory/index.json", "{}");
    fixture.write("main.mjs", "");
    let base = source_identity(fixture.path("main.mjs").to_str().unwrap(), true).unwrap();
    let runtime = tuki_runtime::builder().build().unwrap();
    let requests = ["dual", "./plain", "./directory", "buffer", "node:fs"];
    let actual: Vec<_> = requests
        .iter()
        .map(|request| {
            runtime
                .resolve_module(&base, request, ResolveMode::Require)
                .unwrap()
        })
        .collect();
    let expected = Command::new("node")
        .args([
            "--input-type=module",
            "--eval",
            r#"
        import { createRequire } from 'node:module';
        import { pathToFileURL } from 'node:url';

        const require = createRequire(process.argv[1]);

        for (const specifier of ['dual', './plain', './directory', 'buffer', 'node:fs']) {
            const path = require.resolve(specifier);
            const resolved = path === 'buffer' ? 'node:buffer' : path;

            console.log(resolved.startsWith('node:') ? resolved : pathToFileURL(resolved).href);
        }
    "#,
            &base,
        ])
        .output()
        .unwrap();

    assert_eq!(
        runtime
            .resolve_module(&base, "inexact", ResolveMode::Require)
            .unwrap_err()
            .code,
        "MODULE_NOT_FOUND"
    );

    assert!(expected.status.success(), "{expected:?}");
    assert_eq!(
        actual.join("\n") + "\n",
        String::from_utf8(expected.stdout).unwrap()
    );
}

#[tokio::test]
async fn ambiguous_format_detection_does_not_read_mutable_error_properties() {
    let fixture = Fixture::new();

    package(&fixture, "probe", "{}", "export default 42;");

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
        Object.defineProperty(SyntaxError.prototype, 'name', {
            get() {
                throw new Error('Format detection read user-modified error properties');
            },
        });

        equal((await import('probe')).default, 42);
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn malformed_json_remains_a_syntax_error_with_modified_global_json() {
    let fixture = Fixture::new();

    fixture.write("nul.json", "{\"value\":\u{0}}");
    fixture.write("data.json", r#"{ "answer": 42 }"#);

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
        JSON.parse = () => {
            throw new Error('Mutable JSON.parse was used');
        };

        const data = await import('./data.json', { with: { type: 'json' } });

        equal(data.default.answer, 42);

        let caught;

        try {
            await import('./nul.json', { with: { type: 'json' } });
        } catch (error) {
            caught = error;
        }

        assert(caught instanceof SyntaxError);
        assert(caught.message.includes('nul.json'), caught.message);
    "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn file_entrypoints_reuse_the_engine_cache_across_host_requests() {
    let fixture = Fixture::new();
    let path = fixture.write(
        "entry.mjs",
        r#"
        globalThis.fileExecutions = (globalThis.fileExecutions || 0) + 1;

        if (globalThis.fileExecutions !== 1) throw new Error('Entrypoint executed again');
    "#,
    );
    let url = source_identity(path.to_str().unwrap(), true).unwrap();
    let mut runtime = tuki_runtime::builder().build().unwrap();

    runtime
        .execute_main_module(path.to_str().unwrap())
        .await
        .unwrap();
    runtime.execute_main_module(&url).await.unwrap();
}

#[tokio::test]
async fn oxc_builtin_redirects_cannot_bypass_strict_registry_namespaces() {
    use tuki_core::{
        extension::Extension,
        module_loader::registry::{Access, BuiltinModule},
        rquickjs::{Ctx, Module, Result, module::Declared},
    };

    fn load<'js>(ctx: &Ctx<'js>, name: &str) -> Result<Module<'js, Declared>> {
        Module::declare(ctx.clone(), name, "export default true;")
    }

    static MODULES: &[BuiltinModule] = &[BuiltinModule::new(
        "node:assert",
        None,
        Access::Strict,
        load,
    )];

    let fixture = Fixture::new();

    fixture.write(
        "package.json",
        r###"
        {
            "imports": {
                "#bare": "assert",
                "#explicit": "node:assert"
            }
        }
    "###,
    );
    let extension = Extension {
        modules: MODULES,
        ..Extension::new("strict")
    };
    let mut runtime = tuki_core::Tuki::builder()
        .package_resolution(true)
        .extension(extension)
        .build()
        .unwrap();

    fixture
        .run(
            &mut runtime,
            r#"
        import explicit from 'node:assert';
        import mapped from '#explicit';

        equal(explicit, true);
        equal(mapped, explicit);

        for (const name of ['assert', '#bare']) {
            let failed = false;

            try {
                await import(name);
            } catch {
                failed = true;
            }

            assert(failed, name);
        }
    "#,
        )
        .await
        .unwrap();
}
