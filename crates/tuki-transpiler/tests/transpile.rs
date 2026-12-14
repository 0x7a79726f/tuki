use tuki_transpiler::{SourceLanguage, TranspileOptions, transpile};

#[test]
fn typescript_codegen_preserves_esm_and_emits_runtime_constructs() {
    let source = r#"
        import type { Missing } from './types.ts';
        import { value } from './dependency.js';

        export enum Kind { First, Answer = 42 }

        export namespace Values {
            export const answer: number = Kind.Answer;
        }

        export class Item {
            constructor(public value: number) {}
        }

        export const result: string = value;
    "#;
    let output = transpile(source, "fixture.ts", &TranspileOptions::default()).unwrap();

    assert!(!output.javascript.contains("Missing"));
    assert!(!output.javascript.contains(": number"));
    assert!(output.javascript.contains("import { value }"));
    assert!(output.javascript.contains("export"));
    assert!(output.javascript.contains("this.value = value"));
    assert!(output.javascript.contains("42"));
    assert_eq!(output.source_map.get_source(0), Some("fixture.ts"));
    assert!(output.source_map.get_tokens().next().is_some());
    assert!(!output.source_map.to_json_string().contains(source));
}

#[test]
fn diagnostics_use_original_identity_and_location() {
    let error = transpile(
        "const valid: number = 1;\nconst broken: = 2;",
        "/original/broken.ts",
        &TranspileOptions::default(),
    )
    .err()
    .unwrap()
    .to_string();

    assert!(error.contains("/original/broken.ts:2:15:"), "{error}");
    assert!(error.contains("broken"), "{error}");
}

#[test]
fn semantic_syntax_errors_are_reported_without_type_checking() {
    let valid = "export const value: number = 'not a number';";
    let invalid = "let duplicate = 1;\nlet duplicate = 2;";

    assert!(transpile(valid, "types.ts", &Default::default()).is_ok());
    assert!(transpile(invalid, "duplicate.ts", &Default::default()).is_err());
}

#[test]
fn jsx_never_chooses_a_runtime_implicitly() {
    for language in [SourceLanguage::Jsx, SourceLanguage::Tsx] {
        let options = TranspileOptions {
            language,
            jsx: None,
            ..TranspileOptions::default()
        };
        let error = transpile("export const view = <View />;", "view.tsx", &options)
            .err()
            .unwrap()
            .to_string();

        assert!(error.contains("explicit JSX runtime options"));
    }
}

#[test]
fn decorators_fail_with_original_locations_instead_of_preserving_unsupported_syntax() {
    let source = "function decorate(value: any) { return value; }\n@decorate\nclass Item {}";
    let error = transpile(source, "decorated.ts", &Default::default())
        .err()
        .unwrap()
        .to_string();

    assert!(error.contains("decorated.ts:2:1:"), "{error}");
    assert!(error.contains("Decorators are not supported"), "{error}");
}

#[test]
fn commonjs_typescript_constructs_produce_original_transform_diagnostics() {
    let source = "const value: number = 42;\nexport = value;";
    let error = transpile(source, "module.ts", &Default::default())
        .err()
        .unwrap()
        .to_string();

    assert!(error.contains("module.ts:2:1:"), "{error}");
    assert!(error.contains("export assignment"), "{error}");
}

#[test]
fn commonjs_mode_transforms_export_assignment_and_import_equals() {
    let source = "import fs = require('fs');\nconst value: number = 42;\nexport = { fs, value };";
    let options = TranspileOptions {
        commonjs: true,
        ..Default::default()
    };

    let output = transpile(source, "module.cts", &options).unwrap();

    assert!(
        output.javascript.contains("require(\"fs\")"),
        "{}",
        output.javascript
    );
    assert!(
        output.javascript.contains("module.exports ="),
        "{}",
        output.javascript
    );
    assert!(
        !output.javascript.contains(": number"),
        "{}",
        output.javascript
    );
}

#[test]
fn commonjs_mode_keeps_sloppy_mode_unless_the_source_opts_in() {
    let options = TranspileOptions {
        commonjs: true,
        ..Default::default()
    };

    let sloppy = transpile(
        "const value: number = 1;\nexport = value;",
        "sloppy.cts",
        &options,
    )
    .unwrap();
    let strict = transpile(
        "'use strict';\nconst value: number = 1;\nexport = value;",
        "strict.cts",
        &options,
    )
    .unwrap();

    assert!(
        !sloppy.javascript.contains("use strict"),
        "{}",
        sloppy.javascript
    );
    assert!(
        strict.javascript.contains("use strict"),
        "{}",
        strict.javascript
    );
}

#[test]
fn explicit_classic_jsx_options_can_use_a_non_react_factory() {
    use tuki_transpiler::{JsxRuntime, JsxTransformOptions};

    let options = TranspileOptions {
        language: SourceLanguage::Tsx,
        jsx: Some(JsxTransformOptions {
            runtime: JsxRuntime::Classic,
            pragma: Some("createElement".into()),
            pragma_frag: Some("Fragment".into()),
            ..Default::default()
        }),
        ..TranspileOptions::default()
    };
    let output = transpile("export const view = <View />;", "view.tsx", &options).unwrap();

    assert!(
        output.javascript.contains("createElement(View"),
        "{}",
        output.javascript
    );
    assert!(!output.javascript.contains("react"));
    assert!(!output.javascript.contains("<View"));
}

#[test]
fn require_imports_are_rejected_but_namespace_aliases_are_transformed() {
    let source = "import fs = require('fs');\nexport const read = fs.readFile;";
    let error = transpile(source, "require.ts", &Default::default())
        .err()
        .unwrap()
        .to_string();
    let alias = r#"
        namespace Values {
            export namespace Nested {
                export const value = 42;
            }
        }

        import Nested = Values.Nested;

        export const value = Nested.value;
    "#;

    assert!(error.contains("require.ts:1:1:"), "{error}");
    assert!(error.contains("CommonJS"), "{error}");
    assert!(transpile(alias, "alias.ts", &Default::default()).is_ok());
}

#[test]
fn diagnostic_locations_count_ecmascript_line_terminators_and_utf16_columns() {
    for separator in ["\n", "\r", "\r\n", "\u{2028}", "\u{2029}"] {
        let source = format!("const valid = '😀';{separator}const broken: = 2;");
        let error = transpile(&source, "lines.ts", &Default::default())
            .err()
            .unwrap()
            .to_string();

        assert!(error.contains("lines.ts:2:15:"), "{error}");
    }

    let error = transpile(
        "const value = '😀'; const broken: = 2;",
        "unicode.ts",
        &Default::default(),
    )
    .err()
    .unwrap()
    .to_string();

    assert!(error.contains("unicode.ts:1:35:"), "{error}");
}
