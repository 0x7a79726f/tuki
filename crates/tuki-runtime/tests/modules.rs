#![cfg(feature = "standard")]

#[path = "support/fixture.rs"]
mod support;

use support::Fixture;

#[cfg(feature = "typescript")]
mod typescript {
    use super::*;

    #[tokio::test]
    async fn in_memory_typescript_uses_the_file_pipeline_and_relative_imports() {
        let fixture = Fixture::new();
        fixture.write("dependency.ts", "export const value: number = 42;");
        let path = fixture.path("not-on-disk.ts");

        tuki_runtime::builder()
            .build()
            .unwrap()
            .execute_main(
                r#"
                    import { value } from './dependency.ts';

                    const result: number = value;

                    if (result !== 42) {
                        throw new Error('Incorrect result');
                    }
                "#,
                path.to_str(),
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn source_maps_belong_to_the_owning_runtime() {
        let fixture = Fixture::new();
        let path = fixture.path("same.ts");
        let mut first = tuki_runtime::builder().build().unwrap();
        let mut second = tuki_runtime::builder().build().unwrap();
        let code = "enum Kind { Value = 1 }\nthrow new Error('first');";
        let shifted = "enum Kind { Value = 1 }\n\n\nthrow new Error('second');";
        let (first, second) = tokio::join!(
            first.execute_main(code, path.to_str()),
            second.execute_main(shifted, path.to_str()),
        );
        let first = first.unwrap_err().to_string();
        let second = second.unwrap_err().to_string();

        assert!(first.contains("same.ts:2:7"), "{first}");
        assert!(second.contains("same.ts:4:7"), "{second}");
    }
}

mod sloppy_imports {
    use super::*;

    async fn run(fixture: &Fixture, sloppy_imports: bool, code: &str) -> Result<(), String> {
        let path = fixture.path("main.mjs");

        tuki_runtime::builder()
            .sloppy_imports(sloppy_imports)
            .build()
            .unwrap()
            .execute_main(code, path.to_str())
            .await
            .map_err(|error| error.to_string())
    }

    #[tokio::test]
    async fn missing_extensions_are_errors_by_default() {
        let fixture = Fixture::new();
        fixture.write("value.js", "export const value = 1;");

        let error = run(&fixture, false, "import './value';").await.unwrap_err();

        assert!(error.contains("ERR_MODULE_NOT_FOUND"), "{error}");
    }

    #[tokio::test]
    async fn imports_and_requires_find_javascript_without_extensions() {
        let fixture = Fixture::new();
        fixture.write("value.js", "export const value = 'value.js';");
        fixture.write("module.mjs", "export const value = 'module.mjs';");
        fixture.write(
            "directory/index.js",
            "export const value = 'directory/index.js';",
        );

        run(
            &fixture,
            true,
            r#"
                import { createRequire } from 'node:module';
                import { value } from './value';
                import { value as module } from './module';
                import { value as directory } from './directory';

                const require = createRequire(import.meta.url);
                const results = [value, module, directory, require('./module').value];
                const expected = ['value.js', 'module.mjs', 'directory/index.js', 'module.mjs'];

                if (results.join() !== expected.join()) {
                    throw new Error(`Unexpected modules: ${results}`);
                }
            "#,
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn packages_keep_node_resolution() {
        let fixture = Fixture::new();
        fixture.write(
            "node_modules/package/package.json",
            r#"{ "exports": "./index.mjs" }"#,
        );
        fixture.write("node_modules/package/index.mjs", "import './helper';");
        fixture.write("node_modules/package/helper.js", "");

        let error = run(&fixture, true, "import 'package';").await.unwrap_err();

        assert!(error.contains("ERR_MODULE_NOT_FOUND"), "{error}");
        assert!(error.contains("helper"), "{error}");
    }

    #[cfg(feature = "typescript")]
    #[tokio::test]
    async fn imports_find_typescript_sources() {
        let fixture = Fixture::new();
        fixture.write("value.ts", "export const value: string = 'value.ts';");
        fixture.write("renamed.ts", "export const value: string = 'renamed.ts';");
        fixture.write("module.mts", "export const value: string = 'module.mts';");
        fixture.write("common.cts", "module.exports = 'common.cts';");
        fixture.write("existing.js", "export const value = 'existing.js';");
        fixture.write("existing.ts", "export const value: string = 'existing.ts';");
        fixture.write(
            "directory/index.ts",
            "export const value: string = 'directory/index.ts';",
        );
        fixture.write(
            "url.ts",
            "export const value: string = new URL(import.meta.url).search;",
        );

        run(
            &fixture,
            true,
            r#"
                import { value } from './value';
                import { value as renamed } from './renamed.js';
                import { value as module } from './module.mjs';
                import { value as existing } from './existing.js';
                import { value as directory } from './directory/';
                import { value as search } from './url?version=1';
                import common from './common';

                const dynamic = await import('./value');
                const results = [
                    value,
                    renamed,
                    module,
                    existing,
                    directory,
                    search,
                    dynamic.value,
                    common,
                ];
                const expected = [
                    'value.ts',
                    'renamed.ts',
                    'module.mts',
                    'existing.js',
                    'directory/index.ts',
                    '?version=1',
                    'value.ts',
                    'common.cts',
                ];

                if (results.join() !== expected.join()) {
                    throw new Error(`Unexpected modules: ${results}`);
                }
                if (!import.meta.resolve('./value').endsWith('/value.ts')) {
                    throw new Error('import.meta.resolve did not use sloppy imports');
                }
            "#,
        )
        .await
        .unwrap();
    }

    #[cfg(feature = "typescript")]
    #[tokio::test]
    async fn requires_find_typescript_sources() {
        let fixture = Fixture::new();
        fixture.write("value.ts", "module.exports = 'value.ts';");
        fixture.write("renamed.ts", "module.exports = 'renamed.ts';");
        fixture.write("common.cts", "module.exports = 'common.cts';");
        fixture.write(
            "directory/index.ts",
            "module.exports = 'directory/index.ts';",
        );
        fixture.write(
            "entry.cts",
            r#"
                const results: string[] = [
                    require('./value'),
                    require('./renamed.js'),
                    require('./common.cjs'),
                    require('./common'),
                    require('./directory'),
                ];

                module.exports = results.join();
            "#,
        );

        run(
            &fixture,
            true,
            r#"
                import results from './entry.cjs';

                if (results !== 'value.ts,renamed.ts,common.cts,common.cts,directory/index.ts') {
                    throw new Error(`Unexpected modules: ${results}`);
                }
            "#,
        )
        .await
        .unwrap();
    }

    #[cfg(feature = "typescript")]
    #[tokio::test]
    async fn workers_inherit_sloppy_imports() {
        let fixture = Fixture::new();
        fixture.write("value.ts", "export const value: string = 'value.ts';");
        fixture.write(
            "worker.mjs",
            r#"
                import { parentPort } from 'node:worker_threads';
                import { value } from './value';

                parentPort.postMessage(value);
            "#,
        );

        run(
            &fixture,
            true,
            r#"
                import { Worker } from 'node:worker_threads';
                import { once } from 'node:events';

                const worker = new Worker(new URL('./worker.mjs', import.meta.url));
                const [message] = await once(worker, 'message');

                if (message !== 'value.ts') {
                    throw new Error(`Unexpected worker message: ${message}`);
                }
            "#,
        )
        .await
        .unwrap();
    }

    #[cfg(not(feature = "typescript"))]
    #[tokio::test]
    async fn javascript_only_builds_do_not_probe_typescript() {
        let fixture = Fixture::new();
        fixture.write("value.ts", "export const value = 'value.ts';");

        let error = run(&fixture, true, "import './value.js';")
            .await
            .unwrap_err();

        assert!(error.contains("ERR_MODULE_NOT_FOUND"), "{error}");
    }
}

#[cfg(feature = "typescript")]
mod jsx {
    use super::*;

    /// A JSX runtime package whose elements are readable strings.
    fn write_runtime(fixture: &Fixture) {
        fixture.write(
            "node_modules/test-jsx/package.json",
            r#"{
                "exports": {
                    "./jsx-runtime": "./runtime.mjs",
                    "./jsx-dev-runtime": "./runtime.mjs"
                }
            }"#,
        );
        fixture.write(
            "node_modules/test-jsx/runtime.mjs",
            r#"
                export const Fragment = 'Fragment';

                export function jsx(type, props) {
                    return `automatic:${type}:${props.children ?? ''}`;
                }

                export function jsxDEV(type, props, key, isStatic, source) {
                    return `development:${type}:${source.lineNumber}`;
                }

                export const jsxs = jsx;
            "#,
        );
    }

    async fn run(fixture: &Fixture, tsconfig: &str, code: &str) -> Result<(), String> {
        tuki_runtime::builder()
            .sloppy_imports(true)
            .tsconfig_path(Some(fixture.path(tsconfig)))
            .build()
            .unwrap()
            .execute_main(code, fixture.path("main.mjs").to_str())
            .await
            .map_err(|error| error.to_string())
    }

    #[tokio::test]
    async fn pragmas_select_a_runtime_without_a_project_file() {
        let fixture = Fixture::new();
        write_runtime(&fixture);
        fixture.write(
            "classic.jsx",
            r#"
                /** @jsx h */
                const h = (type, props, ...children) => `classic:${type}:${children.join('')}`;

                export default <b>{1 + 1}</b>;
            "#,
        );
        fixture.write(
            "automatic.tsx",
            r#"
                // @jsxImportSource test-jsx
                const label: string = 'text';

                export default <span>{label}</span>;
            "#,
        );

        run(
            &fixture,
            "missing.json",
            r#"
                import classic from './classic.jsx';
                import automatic from './automatic.tsx';

                if (`${classic} ${automatic}` !== 'classic:b:2 automatic:span:text') {
                    throw new Error(`Unexpected elements: ${classic} ${automatic}`);
                }
            "#,
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn project_files_select_the_runtime() {
        let fixture = Fixture::new();
        write_runtime(&fixture);
        fixture.write(
            "base.json",
            r#"{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "test-jsx" } }"#,
        );
        fixture.write(
            "tsconfig.json",
            "{\n    // Project files allow comments and trailing commas.\n    \"extends\": \"./base.json\",\n}",
        );
        fixture.write(
            "development.json",
            r#"{ "compilerOptions": { "jsx": "react-jsxdev", "jsxImportSource": "test-jsx" } }"#,
        );
        fixture.write(
            "classic.json",
            r#"{ "compilerOptions": { "jsx": "react", "jsxFactory": "h" } }"#,
        );
        fixture.write(
            "view.tsx",
            "const n: number = 1;\nexport default <i>{n}</i>;",
        );
        fixture.write("components/index.jsx", "export default <u />;");
        fixture.write(
            "factory.jsx",
            "const h = (type) => `classic:${type}`;\nexport default <s />;",
        );

        run(
            &fixture,
            "tsconfig.json",
            r#"
                import { createRequire } from 'node:module';
                import view from './view.js';
                import component from './components';

                const require = createRequire(import.meta.url);
                const required = require('./view').default;
                const results = [view, component, required].join();

                if (results !== 'automatic:i:1,automatic:u:,automatic:i:1') {
                    throw new Error(`Unexpected elements: ${results}`);
                }
            "#,
        )
        .await
        .unwrap();
        run(
            &fixture,
            "development.json",
            r#"
                import view from './view';

                if (view !== 'development:i:2') {
                    throw new Error(`Unexpected element: ${view}`);
                }
            "#,
        )
        .await
        .unwrap();
        run(
            &fixture,
            "classic.json",
            r#"
                import element from './factory';

                if (element !== 'classic:s') {
                    throw new Error(`Unexpected element: ${element}`);
                }
            "#,
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn files_without_a_runtime_need_a_usable_project_file() {
        let fixture = Fixture::new();
        fixture.write("view.jsx", "export default <div />;");
        fixture.write("empty.json", r#"{ "compilerOptions": {} }"#);
        fixture.write(
            "preserve.json",
            r#"{ "compilerOptions": { "jsx": "preserve" } }"#,
        );
        let code = "import './view.jsx';";

        let missing = run(&fixture, "missing.json", code).await.unwrap_err();
        let empty = run(&fixture, "empty.json", code).await.unwrap_err();
        let preserve = run(&fixture, "preserve.json", code).await.unwrap_err();

        assert!(missing.contains("Cannot find project file"), "{missing}");
        assert!(missing.contains("missing.json"), "{missing}");
        assert!(empty.contains("compilerOptions.jsx"), "{empty}");
        assert!(empty.contains("@jsxImportSource"), "{empty}");
        assert!(preserve.contains("\"preserve\" cannot run"), "{preserve}");
    }

    #[tokio::test]
    async fn workers_inherit_the_project_file() {
        let fixture = Fixture::new();
        write_runtime(&fixture);
        fixture.write(
            "project.json",
            r#"{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "test-jsx" } }"#,
        );
        fixture.write(
            "worker.jsx",
            r#"
                import { parentPort } from 'node:worker_threads';

                parentPort.postMessage(<p />);
            "#,
        );

        run(
            &fixture,
            "project.json",
            r#"
                import { Worker } from 'node:worker_threads';
                import { once } from 'node:events';

                const worker = new Worker(new URL('./worker.jsx', import.meta.url));
                const [message] = await once(worker, 'message');

                if (message !== 'automatic:p:') {
                    throw new Error(`Unexpected worker message: ${message}`);
                }
            "#,
        )
        .await
        .unwrap();
    }
}
