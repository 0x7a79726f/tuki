//! Source preparation for interactive scripts. Ordinary JavaScript keeps its source text.
//! Awaited declarations use the same hoisting approach as Node's REPL.

use oxc_allocator::Allocator;
use oxc_ast::ast::{
    ArrowFunctionExpression, AwaitExpression, BindingIdentifier, Class, ForInStatement,
    ForOfStatement, Function, ImportDeclaration, ImportDeclarationSpecifier, ImportExpression,
    ReturnStatement, Statement, VariableDeclaration, VariableDeclarationKind,
};
use oxc_ast_visit::{Visit, walk};
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType, Span};
use oxc_syntax::scope::ScopeFlags;

use crate::{
    module_loader::{evaluation, loader},
    values::{Ctx, Error, Object, Result, Value},
};

pub struct PreparedInput {
    pub source: String,
    pub asynchronous: bool,
    pub incomplete: bool,
}

struct Edit {
    span: Span,
    replacement: String,
}

fn apply_edits(source: &str, mut edits: Vec<Edit>) -> String {
    // Preserve insertion order at equal offsets, including an opening return wrapper.
    edits.sort_by_key(|edit| (edit.span.start, edit.span.end));
    let mut output = String::with_capacity(source.len());
    let mut position = 0;

    for edit in edits {
        output.push_str(&source[position..edit.span.start as usize]);
        output.push_str(&edit.replacement);
        position = edit.span.end as usize;
    }

    output.push_str(&source[position..]);
    output
}

fn insert(edits: &mut Vec<Edit>, offset: u32, replacement: String) {
    edits.push(Edit {
        span: Span::new(offset, offset),
        replacement,
    });
}

fn quote(value: &str) -> String {
    // Serializing a string cannot fail.
    serde_json::Value::String(value.to_owned()).to_string()
}

/// Imports always use the existing module registry and main realm, including when
/// the interactive script runs in a separate VM context.
pub fn import<'js>(
    ctx: Ctx<'js>,
    base: &str,
    specifier: &str,
    attribute_keys: &[String],
    kind: Option<&str>,
) -> Result<Vec<Value<'js>>> {
    if !base.starts_with("file:") {
        return Err(Error::type_error(
            "A REPL import requires a file URL referrer",
        ));
    }

    let module = loader::load_module(ctx, base, specifier, attribute_keys, kind)?;
    let promise = evaluation::evaluate(ctx, module)?;
    let namespace = Object::from_raw(ctx, module.get_module_namespace(ctx.vm())).as_value();

    Ok(vec![promise.as_value(), namespace])
}

/// Parse JavaScript first so that valid JavaScript never passes through the
/// TypeScript transformer. The parser also distinguishes incomplete input.
pub fn prepare(source: &str, import_helper: &str) -> Result<PreparedInput> {
    let allocator = Allocator::default();
    let parsed = parse_input(&allocator, source);
    let mut source = source.to_owned();

    if !parsed.diagnostics.is_empty() {
        #[cfg(feature = "typescript")]
        {
            let typed = Parser::new(&allocator, &source, SourceType::ts()).parse();

            if typed.diagnostics.is_empty() {
                source = tuki_transpiler::transpile(
                    &source,
                    "repl.ts",
                    &tuki_transpiler::TranspileOptions::default(),
                )
                .map_err(|error| Error::syntax_error(error.to_string()))?
                .javascript;
            } else if incomplete(&typed, source.len()) {
                return Ok(PreparedInput {
                    source,
                    asynchronous: false,
                    incomplete: true,
                });
            } else {
                return Err(Error::syntax_error(
                    parsed.diagnostics[0].message.to_string(),
                ));
            }
        }

        #[cfg(not(feature = "typescript"))]
        {
            if incomplete(&parsed, source.len()) {
                return Ok(PreparedInput {
                    source,
                    asynchronous: false,
                    incomplete: true,
                });
            }

            return Err(Error::syntax_error(
                parsed.diagnostics[0].message.to_string(),
            ));
        }
    }

    // An initial object literal is an expression in the REPL, rather than a block.
    if source.trim_start().starts_with('{') {
        let expression = format!("({source}\n)");
        let parsed = parse_input(&allocator, &expression);

        if parsed.diagnostics.is_empty() {
            source = expression;
        }
    }

    let parsed = parse_input(&allocator, &source);
    let mut imports = Imports {
        helper: import_helper,
        source: &source,
        edits: Vec::new(),
        unsupported: None,
    };

    imports.visit_program(&parsed.program);

    if let Some(message) = imports.unsupported {
        return Err(Error::syntax_error(message));
    }

    let source = apply_edits(&source, imports.edits);
    let parsed = parse_input(&allocator, &source);
    let mut awaited = AwaitedInput {
        top_level: parsed.program.body.iter().map(GetSpan::span).collect(),
        iterable: Vec::new(),
        edits: Vec::new(),
        declarations: String::new(),
        contains_await: false,
        contains_return: false,
    };

    awaited.visit_program(&parsed.program);

    if !awaited.contains_await || awaited.contains_return {
        return Ok(PreparedInput {
            source,
            asynchronous: false,
            incomplete: false,
        });
    }

    if let Some(Statement::ExpressionStatement(statement)) = parsed
        .program
        .body
        .iter()
        .rfind(|statement| !matches!(statement, Statement::EmptyStatement(_)))
    {
        insert(
            &mut awaited.edits,
            statement.span.start,
            "return { value: (".into(),
        );
        insert(
            &mut awaited.edits,
            statement.expression.span().end,
            ") }".into(),
        );
    }

    let body = apply_edits(&source, awaited.edits);

    Ok(PreparedInput {
        // The value wrapper prevents async return from adopting a result promise
        // that the user did not await, such as `(await object).promise`.
        source: format!("{}(async () => {{\n{body}\n}})()", awaited.declarations),
        asynchronous: true,
        incomplete: false,
    })
}

fn incomplete(parsed: &oxc_parser::ParserReturn<'_>, length: usize) -> bool {
    parsed.diagnostics.iter().all(|diagnostic| {
        diagnostic.message.contains("Unterminated")
            || diagnostic
                .labels
                .iter()
                .any(|label| label.offset() as usize >= length)
    })
}

fn parse_input<'a>(allocator: &'a Allocator, source: &'a str) -> oxc_parser::ParserReturn<'a> {
    let parsed = Parser::new(allocator, source, SourceType::unambiguous()).parse();

    // Oxc's unambiguous mode does not recognize a standalone `for await` as
    // module syntax. Retry as a module without making ordinary scripts strict.
    if !parsed.diagnostics.is_empty() {
        let module = Parser::new(allocator, source, SourceType::mjs()).parse();

        if module.diagnostics.is_empty() {
            return module;
        }
    }

    parsed
}

struct Imports<'a> {
    helper: &'a str,
    source: &'a str,
    edits: Vec<Edit>,
    unsupported: Option<&'static str>,
}

impl<'a> Visit<'a> for Imports<'_> {
    fn visit_import_expression(&mut self, expression: &ImportExpression<'a>) {
        self.edits.push(Edit {
            span: Span::new(expression.span.start, expression.span.start + 6),
            replacement: self.helper.into(),
        });

        walk::walk_import_expression(self, expression);
    }

    fn visit_import_declaration(&mut self, import: &ImportDeclaration<'a>) {
        if import.phase.is_some() {
            self.unsupported = Some("Import phases are not supported in the REPL");
            return;
        }

        let mut names = Vec::new();
        let mut properties = Vec::new();
        let mut exports = Vec::new();
        let mut namespace = None;

        for specifier in import.specifiers.iter().flatten() {
            let (name, property) = match specifier {
                ImportDeclarationSpecifier::ImportSpecifier(specifier) => (
                    specifier.local.name.to_string(),
                    quote(specifier.imported.name().as_str()),
                ),
                ImportDeclarationSpecifier::ImportDefaultSpecifier(specifier) => {
                    (specifier.local.name.to_string(), quote("default"))
                }
                ImportDeclarationSpecifier::ImportNamespaceSpecifier(specifier) => {
                    namespace = Some(specifier.local.name.to_string());
                    names.push(specifier.local.name.to_string());
                    continue;
                }
            };

            properties.push(format!("{property}: {name}"));
            exports.push(property);
            names.push(name);
        }

        let attributes = import
            .with_clause
            .as_ref()
            .map_or("undefined".into(), |clause| {
                let entries = clause
                    .with_entries
                    .iter()
                    .map(|entry| {
                        let key = entry.key.span();
                        let value = entry.value.span;

                        format!(
                            "{}: {}",
                            &self.source[key.start as usize..key.end as usize],
                            &self.source[value.start as usize..value.end as usize]
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(", ");

                format!("{{ with: {{ {entries} }} }}")
            });
        let specifier = import.source.span;
        let request = format!(
            "await {}({}, {attributes}, [{}])",
            self.helper,
            &self.source[specifier.start as usize..specifier.end as usize],
            exports.join(", "),
        );
        let replacement = if names.is_empty() {
            format!("void ({request});")
        } else if let Some(namespace) = namespace {
            // Default and namespace specifiers can appear together.
            let default = properties.first().map_or(String::new(), |property| {
                format!("void ({{ {property} }} = {namespace});")
            });

            format!(
                "var {}; void ({namespace} = {request}); {default}",
                names.join(", ")
            )
        } else {
            format!(
                "var {}; void ({{ {} }} = {request});",
                names.join(", "),
                properties.join(", ")
            )
        };

        self.edits.push(Edit {
            span: import.span,
            replacement,
        });
    }

    fn visit_export_named_declaration(&mut self, _: &oxc_ast::ast::ExportNamedDeclaration<'a>) {
        self.unsupported = Some("Export declarations are not supported in the REPL");
    }

    fn visit_export_default_declaration(&mut self, _: &oxc_ast::ast::ExportDefaultDeclaration<'a>) {
        self.unsupported = Some("Export declarations are not supported in the REPL");
    }

    fn visit_export_all_declaration(&mut self, _: &oxc_ast::ast::ExportAllDeclaration<'a>) {
        self.unsupported = Some("Export declarations are not supported in the REPL");
    }
}

struct AwaitedInput {
    top_level: Vec<Span>,
    iterable: Vec<Span>,
    edits: Vec<Edit>,
    declarations: String,
    contains_await: bool,
    contains_return: bool,
}

impl<'a> Visit<'a> for AwaitedInput {
    fn visit_await_expression(&mut self, expression: &AwaitExpression<'a>) {
        self.contains_await = true;
        walk::walk_await_expression(self, expression);
    }

    fn visit_return_statement(&mut self, _: &ReturnStatement<'a>) {
        self.contains_return = true;
    }

    fn visit_function(&mut self, function: &Function<'a>, _: ScopeFlags) {
        if function.is_function_declaration()
            && let Some(identifier) = &function.id
        {
            let name = identifier.name.as_str();

            self.declarations.push_str(&format!("var {name}; "));
            insert(
                &mut self.edits,
                function.span.start,
                format!("this.{name} = {name}; "),
            );
        }
    }

    fn visit_arrow_function_expression(&mut self, _: &ArrowFunctionExpression<'a>) {}

    fn visit_class(&mut self, class: &Class<'a>) {
        if self.top_level.contains(&class.span)
            && let Some(identifier) = &class.id
        {
            let name = identifier.name.as_str();

            self.declarations.push_str(&format!("let {name}; "));
            insert(&mut self.edits, class.span.start, format!("{name} = "));
        }

        walk::walk_class(self, class);
    }

    fn visit_static_block(&mut self, _: &oxc_ast::ast::StaticBlock<'a>) {}

    fn visit_for_of_statement(&mut self, statement: &ForOfStatement<'a>) {
        self.contains_await |= statement.r#await;
        self.iterable.push(statement.left.span());
        walk::walk_for_of_statement(self, statement);
    }

    fn visit_for_in_statement(&mut self, statement: &ForInStatement<'a>) {
        self.iterable.push(statement.left.span());
        walk::walk_for_in_statement(self, statement);
    }

    fn visit_variable_declaration(&mut self, declaration: &VariableDeclaration<'a>) {
        let hoist = declaration.kind == VariableDeclarationKind::Var
            || self.top_level.contains(&declaration.span);

        if !hoist {
            walk::walk_variable_declaration(self, declaration);
            return;
        }

        let kind = match declaration.kind {
            VariableDeclarationKind::Var => "var",
            VariableDeclarationKind::Let => "let",
            VariableDeclarationKind::Const => "const",
            _ => return,
        };
        let iterable = self.iterable.contains(&declaration.span);
        let multiple = declaration.declarations.len() > 1;

        self.edits.push(Edit {
            span: Span::new(
                declaration.span.start,
                declaration.span.start + kind.len() as u32,
            ),
            replacement: if iterable {
                String::new()
            } else if multiple {
                "void (".into()
            } else {
                "void ".into()
            },
        });

        let mut bindings = Bindings(Vec::new());

        for declarator in &declaration.declarations {
            bindings.visit_binding_pattern(&declarator.id);

            if !iterable {
                insert(&mut self.edits, declarator.span.start, "(".into());
                let ending = if declarator.init.is_some() {
                    ")"
                } else {
                    "=undefined)"
                };

                insert(&mut self.edits, declarator.span.end, ending.into());
            }
        }

        if multiple
            && !iterable
            && let Some(last) = declaration.declarations.last()
        {
            insert(&mut self.edits, last.span.end, ")".into());
        }

        let kind = if declaration.kind == VariableDeclarationKind::Var {
            "var"
        } else {
            "let"
        };
        self.declarations
            .push_str(&format!("{kind} {}; ", bindings.0.join(", ")));
        walk::walk_variable_declaration(self, declaration);
    }
}

struct Bindings(Vec<String>);

impl<'a> Visit<'a> for Bindings {
    fn visit_binding_identifier(&mut self, identifier: &BindingIdentifier<'a>) {
        self.0.push(identifier.name.to_string());
    }

    fn visit_expression(&mut self, _: &oxc_ast::ast::Expression<'a>) {}
}
