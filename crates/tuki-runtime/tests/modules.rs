#![cfg(feature = "standard")]

mod support;

use support::{Fixture, js_path, run};

#[tokio::test]
async fn unsupported_entrypoints_and_imports_share_analysis() {
    for (name, message) in [
        ("unsupported.cjs", "CommonJS"),
        ("unsupported.cts", "CommonJS"),
        ("unsupported.d.ts", "declaration"),
        ("unsupported.d.mts", "declaration"),
        ("unsupported.d.cts", "declaration"),
        ("unsupported.jsx", "JSX"),
        ("unsupported.tsx", "JSX"),
        ("unsupported.json", "Json"),
        ("unsupported.yaml", "Yaml"),
        ("unsupported.yml", "Yaml"),
        ("unsupported.txt", "Text"),
        ("unsupported.wasm", "WebAssembly"),
        ("unsupported.unknown", "Unknown"),
    ] {
        let fixture = Fixture::new();
        let path = fixture.write(name, "this is deliberately not JavaScript");
        let error = tuki_runtime::builder()
            .build()
            .unwrap()
            .execute_main_module(path.to_str().unwrap())
            .await
            .unwrap_err()
            .to_string();

        assert!(error.contains(message), "{name}: {error}");

        fixture
            .run(
                &mut tuki_runtime::builder().build().unwrap(),
                &format!(
                    r#"
                        let error;

                        try {{
                            await import({});
                        }} catch (caught) {{
                            error = caught;
                        }}

                        assert(error instanceof Error);
                        assert(error.message.includes('{message}'), error.message);
                    "#,
                    js_path(&path)
                ),
            )
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn compiled_builtins_work_without_runtime_transpilation_and_keep_private_access() {
    run(r#"
        import { Buffer } from 'node:buffer';
        import { setImmediate as immediate } from 'timers/promises';

        equal(Buffer.from('compiled').toString(), 'compiled');
        equal(await immediate(42), 42);
        equal(await import('buffer'), await import('node:buffer'));

        for (const name of ['tuki:core/ops', 'tuki:core/encoding', 'tuki:core/primordials']) {
            let denied = false;

            try {
                await import(name);
            } catch {
                denied = true;
            }

            assert(denied, name);
        }
    "#)
    .await;
}

#[tokio::test]
async fn compiled_builtin_stacks_map_back_to_typescript() {
    run(r#"
        let stack;

        try {
            queueMicrotask(null);
        } catch (error) {
            stack = error.stack;

            equal(error.name, 'TypeError');
        }

        assert(stack.includes('crates/tuki-core/src/js/core/microtasks.ts:8:19'), stack);
        assert(stack.includes('queueMicrotask'), stack);
        assert(!stack.includes('OUT_DIR'), stack);

        const { Console } = await import('console');
        let trace;
        const logger = new Console(undefined, (text) => {
            trace = text;
        });

        logger.trace('trace marker');

        assert(trace.includes('trace marker'), trace);
        assert(trace.includes('extensions/console/js/console.ts:'), trace);
        assert(trace.includes('main.js:'), trace);
    "#)
    .await;
}

#[cfg(feature = "typescript")]
mod typescript {
    use super::*;

    #[tokio::test]
    async fn entrypoints_and_mixed_graphs_transform_typescript_and_preserve_identity() {
        let fixture = Fixture::new();
        let dependency = fixture.write(
            "nested/dependency.mts",
            r#"
                import { setImmediate } from 'timers/promises';

                globalThis.loads = (globalThis.loads || 0) + 1;

                export enum Answer { Value = 42 }

                export namespace Values {
                    export const answer: number = Answer.Value;
                }

                export class Item {
                    constructor(public value: number) {}
                }

                export const value: number = await setImmediate(Values.answer);
            "#,
        );
        fixture.write(
            "bridge.js",
            r#"
                export { value, Item } from './nested/dependency.mts';
            "#,
        );
        let main = fixture.write(
            "main.ts",
            &format!(
                r#"
                    import {{ value, Item }} from './bridge.js';
                    import * as relative from './nested/dependency.mts';
                    import type {{ Missing }} from './not-loaded.d.ts';

                    const absolute = await import({});
                    const normalized = await import('./nested/../nested/dependency.mts');
                    const result: number = new Item(value).value;

                    if (result !== 42 || relative !== absolute || relative !== normalized) {{
                        throw new Error('TypeScript graph or canonical identity failed');
                    }}

                    if (globalThis.loads !== 1) {{
                        throw new Error('Module was loaded more than once');
                    }}
                "#,
                js_path(&dependency)
            ),
        );

        tuki_runtime::builder()
            .build()
            .unwrap()
            .execute_main_module(main.to_str().unwrap())
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn javascript_entrypoint_can_dynamically_import_typescript() {
        let fixture = Fixture::new();
        fixture.write("value.ts", "export const value: number = 42;");

        fixture
            .run(
                &mut tuki_runtime::builder().build().unwrap(),
                r#"
                    const { value } = await import('./value.ts');

                    equal(value, 42);
                "#,
            )
            .await
            .unwrap();
    }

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
    async fn parser_diagnostics_retain_original_source_locations() {
        let fixture = Fixture::new();
        let path = fixture.write("broken.ts", "const value: number = 1;\nconst broken: = 2;");
        let error = tuki_runtime::builder()
            .build()
            .unwrap()
            .execute_main_module(path.to_str().unwrap())
            .await
            .unwrap_err()
            .to_string();

        assert!(error.contains("broken.ts:2:15:"), "{error}");

        fixture
            .run(
                &mut tuki_runtime::builder().build().unwrap(),
                r#"
                    let diagnostic;

                    try {
                        await import('./broken.ts');
                    } catch (error) {
                        diagnostic = error.message;
                    }

                    assert(diagnostic.includes('broken.ts:2:15:'), diagnostic);
                "#,
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn typescript_cannot_import_private_modules_even_after_builtin_loading() {
        let fixture = Fixture::new();
        let path = fixture.write(
            "private.ts",
            r#"
                import 'node:fs';
                import { print } from 'tuki:core/ops';

                const message: string = 'not allowed';

                print(message, false);
            "#,
        );
        let error = tuki_runtime::builder()
            .build()
            .unwrap()
            .execute_main_module(path.to_str().unwrap())
            .await
            .unwrap_err()
            .to_string();

        assert!(error.contains("tuki:core/ops"), "{error}");
    }

    #[tokio::test]
    async fn mapped_error_stacks_preserve_names_native_frames_and_original_lines() {
        let fixture = Fixture::new();
        fixture.write("error.ts", "enum Kind { Value = 1 }\n\nexport function fail(): never {\n    throw new Error('mapped marker');\n}\n");

        fixture
            .run(
                &mut tuki_runtime::builder().build().unwrap(),
                r#"
                    import { fail } from './error.ts';

                    let stack;

                    try {
                        fail();
                    } catch (error) {
                        equal(error.message, 'mapped marker');
                        stack = error.stack;
                    }

                    assert(stack.includes('at fail ('), stack);
                    assert(stack.includes('error.ts:4:15'), stack);
                    assert(stack.includes('main.js:'), stack);

                    let native;

                    try {
                        JSON.parse('malformed');
                    } catch (error) {
                        native = error.stack;
                    }

                    assert(native.includes('(native)'), native);
                "#,
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn mapped_stacks_cover_uncaught_errors_rejections_and_microtasks() {
        for invocation in [
            "fail();",
            "Promise.resolve().then(fail);",
            "queueMicrotask(fail);",
        ] {
            let fixture = Fixture::new();
            let source = format!(
                "enum Kind {{ Value = 1 }}\n\nfunction fail(): never {{\n    throw new Error('mapped marker');\n}}\n\n{invocation}\n"
            );
            let path = fixture.write("error.ts", &source);
            let error = tuki_runtime::builder()
                .build()
                .unwrap()
                .execute_main_module(path.to_str().unwrap())
                .await
                .unwrap_err()
                .to_string();

            assert!(error.contains("mapped marker"), "{error}");
            assert!(error.contains("error.ts:4:15"), "{error}");
            assert!(error.contains("fail"), "{error}");
        }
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

        assert!(first.contains("same.ts:2:11"), "{first}");
        assert!(second.contains("same.ts:4:11"), "{second}");
    }
}

#[cfg(not(feature = "typescript"))]
#[tokio::test]
async fn typescript_entrypoints_and_imports_report_disabled_feature() {
    let fixture = Fixture::new();
    let path = fixture.write("disabled.ts", "export const value: number = 42;");
    let error = tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main_module(path.to_str().unwrap())
        .await
        .unwrap_err()
        .to_string();

    assert!(
        error.contains("Runtime TypeScript support is disabled"),
        "{error}"
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
                let diagnostic;

                try {
                    await import('./disabled.ts');
                } catch (error) {
                    diagnostic = error.message;
                }

                assert(diagnostic.includes('Runtime TypeScript support is disabled'), diagnostic);
            "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn stack_mapping_uses_captured_callsite_methods() {
    run(r#"
        const formatter = Error.prepareStackTrace;

        Error.prepareStackTrace = (error, sites) => sites;

        const sites = new Error().stack;
        const prototype = Object.getPrototypeOf(sites[0]);

        prototype.getFileName = () => {
            throw new Error('mutated CallSite');
        };
        prototype.getLineNumber = () => 99999;
        Error.prepareStackTrace = formatter;

        const stack = new Error('original').stack;

        assert(stack.includes('main.js:'), stack);
        assert(!stack.includes('99999'), stack);
    "#)
    .await;
}

#[cfg(feature = "typescript")]
#[tokio::test]
async fn unicode_columns_and_console_trace_map_to_original_typescript() {
    let fixture = Fixture::new();
    fixture.write(
        "unicode.ts",
        r#"enum Kind { Value = 1 }
export function fail(): never {
    const text: string = '😀'; throw new Error(text);
}
export function trace(logger: { trace(value: string): void }): void {
    logger.trace('mapped trace');
}
"#,
    );

    fixture
        .run(
            &mut tuki_runtime::builder().build().unwrap(),
            r#"
                import { fail, trace } from './unicode.ts';
                import { Console } from 'console';

                try {
                    fail();
                } catch (error) {
                    assert(error.stack.includes('unicode.ts:3:48'), error.stack);
                }

                let output;
                const logger = new Console(undefined, (text) => {
                    output = text;
                });

                trace(logger);

                assert(output.includes('unicode.ts:6:12'), output);
            "#,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn unsupported_binary_media_is_rejected_before_utf8_decoding() {
    let fixture = Fixture::new();
    let path = fixture.path("binary.wasm");

    std::fs::write(&path, [0, 97, 115, 109, 255]).unwrap();

    let error = tuki_runtime::builder()
        .build()
        .unwrap()
        .execute_main_module(path.to_str().unwrap())
        .await
        .unwrap_err()
        .to_string();

    assert!(error.contains("binary.wasm"), "{error}");
    assert!(error.contains("WebAssembly"), "{error}");
    assert!(!error.contains("UTF-8"), "{error}");
}
