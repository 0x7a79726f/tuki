use tuki_core::module_loader::syntax::{
    Language, commonjs_exports, eval_has_module_syntax, format_syntax, module_facts,
    needs_module_require,
};

fn names(source: &str) -> Vec<String> {
    commonjs_exports(source).names.into_iter().collect()
}

#[test]
fn format_syntax_separates_module_syntax_from_wrapper_references() {
    let cases = [
        ("export default 1;", true, false),
        ("import value from './value.js';", true, false),
        ("void import.meta.url;", true, false),
        ("await Promise.resolve();", true, false),
        ("const require = 1;", true, false),
        ("module.exports = 1;", false, true),
        ("console.log(__dirname);", false, true),
        ("void import('./value.js');", false, false),
        ("async function run() { await 1; }", false, false),
    ];

    for (source, module_syntax, wrapper_reference) in cases {
        let syntax = format_syntax(source, Language::JavaScript);

        assert_eq!(syntax.module_syntax, module_syntax, "{source}");
        assert_eq!(syntax.wrapper_reference, wrapper_reference, "{source}");
        assert!(!syntax.invalid, "{source}");
    }
}

#[test]
fn format_syntax_reports_typescript_commonjs_and_invalid_sources() {
    let assignment = format_syntax("const value = 1;\nexport = value;", Language::TypeScript);
    let import_equals = format_syntax("import fs = require('fs');", Language::TypeScript);
    let invalid = format_syntax("let = = 1;", Language::JavaScript);

    assert!(assignment.typescript_commonjs);
    assert!(import_equals.typescript_commonjs);
    assert!(invalid.invalid);
}

#[test]
fn format_syntax_reports_top_level_return() {
    let script = format_syntax(
        "const fs = require('fs');\nif (fs) return;",
        Language::JavaScript,
    );
    let nested = format_syntax("function run() { return; }", Language::JavaScript);

    assert!(script.top_level_return);
    assert!(!script.module_syntax);
    assert!(!script.invalid);
    assert!(!nested.top_level_return);
}

#[test]
fn module_facts_find_top_level_await_and_value_requests() {
    let source = r#"
        import type { Shape } from './types.ts';
        import { value } from './value.ts';
        export * from './reexport.ts';

        async function nested() {
            await value;
        }

        const shape: Shape = { value };
    "#;
    let facts = module_facts(source, Language::TypeScript).unwrap();

    assert!(!facts.top_level_await);
    assert_eq!(facts.requests, vec!["./reexport.ts", "./value.ts"]);

    let awaiting = module_facts("for await (const item of []) {}", Language::JavaScript).unwrap();

    assert!(awaiting.top_level_await);
}

#[test]
fn module_require_is_injected_only_for_free_references() {
    assert!(needs_module_require(
        "export const value = require('./value.cjs');"
    ));
    assert!(!needs_module_require("export const value = 1;"));
    assert!(!needs_module_require(
        "import require from './require.js';\nrequire('./value.cjs');"
    ));
    assert!(!needs_module_require(
        "const require = () => 1;\nexport default require();"
    ));
    assert!(!needs_module_require(
        "function require() {}\nexport default require();"
    ));
    assert!(!needs_module_require(
        "if (true) { var require = () => 1; }\nexport default require();"
    ));
    assert!(needs_module_require(
        "function local() { const require = 1; return require; }\nexport default require('x');"
    ));
}

#[test]
fn commonjs_exports_follow_member_assignment_rules() {
    let source = r#"
        exports.alpha = 1;
        exports['quoted'] = 2;
        module.exports.beta = 3;
        exports.compound += 4;
        exports.default = 5;

        if (false) {
            exports.unreachable = 6;
        }
    "#;

    assert_eq!(
        names(source),
        vec!["alpha", "beta", "quoted", "unreachable"]
    );
}

#[test]
fn commonjs_exports_accept_only_supported_define_property_forms() {
    let source = r#"
        Object.defineProperty(exports, 'value', { value: 1 });
        Object.defineProperty(exports, 'getter', {
            enumerable: true,
            get: function () {
                return source.getter;
            },
        });
        Object.defineProperty(exports, 'method', {
            enumerable: true,
            get() {
                return source['method'];
            },
        });
        Object.defineProperty(exports, 'literal', {
            get() {
                return 'literal';
            },
        });
        Object.defineProperty(exports, 'arrow', { get: () => source });
        Object.defineProperty(exports, 'configurable', {
            configurable: true,
            value: 1,
        });
    "#;

    assert_eq!(names(source), vec!["getter", "method", "value"]);
}

#[test]
fn unsupported_getters_remove_only_defined_names() {
    let source = r#"
        Object.defineProperty(exports, 'defined', { configurable: true, value: 1 });
        Object.defineProperty(exports, 'defined', {
            get() {
                return dynamic();
            },
        });

        exports.assigned = 1;
        Object.defineProperty(exports, 'assigned', {
            get() {
                return dynamic();
            },
        });
    "#;

    assert_eq!(names(source), vec!["assigned"]);
}

#[test]
fn commonjs_object_literals_stop_where_node_stops() {
    let cases = [
        (
            "module.exports = { a, 'b': c, d: e };",
            vec!["a", "b", "d"],
            vec![],
        ),
        ("module.exports = { a, b: 1, c };", vec!["a"], vec![]),
        (
            "module.exports = { a, b: create(), c };",
            vec!["a", "b"],
            vec![],
        ),
        ("module.exports = { a, b() {}, c };", vec!["a", "b"], vec![]),
        (
            "module.exports = { a, get b() { return 1; }, c };",
            vec!["a"],
            vec![],
        ),
        (
            "module.exports = { a, async b() {}, c };",
            vec!["a", "async"],
            vec![],
        ),
        ("module.exports = { a, *b() {}, c };", vec!["a"], vec![]),
        ("module.exports = { [a]: 1, c };", vec![], vec![]),
        (
            "module.exports = { a, ...require('./x'), c };",
            vec!["a", "c"],
            vec!["./x"],
        ),
        ("module.exports = { a, ...create(), c };", vec!["a"], vec![]),
        (
            "module.exports = { a, b: require('./x').y, c };",
            vec!["a", "b"],
            vec!["./x"],
        ),
        // SWC and TypeScript emit this hint for their `Object.defineProperty` getters.
        (
            "0 && (module.exports = { a: null, b: true, c: false, d: this, e, f: this.x, g });",
            vec!["a", "b", "c", "d", "e", "f"],
            vec![],
        ),
        ("module.exports = { a: void 0, c };", vec!["a"], vec![]),
        ("module.exports = { a: typeof c, c };", vec!["a"], vec![]),
        ("module.exports = { a: new Map(), c };", vec!["a"], vec![]),
        (
            "module.exports = { a: function () {}, c };",
            vec!["a"],
            vec![],
        ),
        ("module.exports = { a: x + 1, c };", vec!["a"], vec![]),
        ("module.exports = { a: x ? 1 : 2, c };", vec!["a"], vec![]),
        ("module.exports = { a: (x), c };", vec![], vec![]),
    ];

    for (source, expected_names, expected_reexports) in cases {
        let exports = commonjs_exports(source);
        let actual_names: Vec<_> = exports.names.into_iter().collect();

        assert_eq!(actual_names, expected_names, "{source}");
        assert_eq!(exports.reexports, expected_reexports, "{source}");
    }
}

#[test]
fn commonjs_reexports_use_top_level_helpers_and_the_last_assignment() {
    let typescript = r#"
        __exportStar(require('./star'), exports);
        tslib_1.__exportStar(require('./tslib'), exports);
        __export(require('./legacy'));

        if (condition) {
            __exportStar(require('./nested'), exports);
        }
    "#;

    assert_eq!(
        commonjs_exports(typescript).reexports,
        vec!["./star", "./tslib", "./legacy"]
    );

    let replaced = r#"
        module.exports = require('./first');
        module.exports = require('./second');
    "#;

    assert_eq!(commonjs_exports(replaced).reexports, vec!["./second"]);
}

#[test]
fn babel_reexport_loops_require_a_default_filter() {
    let filtered = r#"
        var _dependency = _interopRequireWildcard(require('./dependency'));

        Object.keys(_dependency).forEach(function (key) {
            if (key === 'default' || key === '__esModule') return;
            if (key in exports && exports[key] === _dependency[key]) return;

            Object.defineProperty(exports, key, {
                enumerable: true,
                get: function () {
                    return _dependency[key];
                },
            });
        });
    "#;
    let unfiltered = r#"
        var _dependency = require('./dependency');

        Object.keys(_dependency).forEach(function (key) {
            exports[key] = _dependency[key];
        });
    "#;

    assert_eq!(commonjs_exports(filtered).reexports, vec!["./dependency"]);
    assert!(commonjs_exports(unfiltered).reexports.is_empty());
}

#[test]
fn eval_input_selects_a_module_only_for_module_syntax() {
    let cases = [
        ("import fs from 'node:fs';", true),
        ("export const value = 1;", true),
        ("console.log(import.meta.url);", true),
        ("await Promise.resolve();", true),
        ("console.log(1);", false),
        // Eval input runs as a script, so wrapper names are ordinary declarations.
        ("const require = 1; let module = 2;", false),
        ("async function f() { await 0; }", false),
        // Invalid input runs as a script, which reports the syntax error.
        ("let = ;", false),
    ];

    for (source, expected) in cases {
        assert_eq!(eval_has_module_syntax(source), expected, "{source}");
    }
}
