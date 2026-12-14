//! Type stripping for `module.stripTypeScriptTypes()` in its default `strip` mode.
//!
//! Node replaces TypeScript-only syntax with whitespace so every remaining character
//! keeps its line and column, and rejects syntax that has runtime semantics, such as
//! enums. Oxc has no such mode (its transformer always reprints the program), so this
//! module walks Oxc's AST and blanks the source ranges of type-only nodes.

use oxc::{
    allocator::Allocator,
    ast::ast::{
        Class, ClassElement, Declaration, ExportDefaultDeclaration, ExportDefaultDeclarationKind,
        ExportFromDeclaration, ExportNamedDeclaration, ExportSpecifier, FormalParameter, Function,
        ImportDeclaration, ImportDeclarationSpecifier, MethodDefinitionType,
        PropertyDefinitionType, Statement, TSAsExpression, TSExportAssignment,
        TSImportEqualsDeclaration, TSNonNullExpression, TSSatisfiesExpression, TSTypeAnnotation,
        TSTypeAssertion, TSTypeParameterDeclaration, TSTypeParameterInstantiation,
        VariableDeclarator,
    },
    ast_visit::{Visit, walk},
    parser::Parser,
    span::{GetSpan, SourceType, Span},
    syntax::scope::ScopeFlags,
};

#[derive(Debug, PartialEq, Eq)]
pub enum StripError {
    /// The source does not parse as TypeScript.
    Invalid(String),
    /// The source uses TypeScript syntax that cannot be erased.
    Unsupported(String),
}

const ENUM: &str = "TypeScript enum is not supported in strip-only mode";
const NAMESPACE: &str = "TypeScript namespace declaration is not supported in strip-only mode";
const PARAMETER_PROPERTY: &str =
    "TypeScript parameter property is not supported in strip-only mode";
const IMPORT_EQUALS: &str =
    "TypeScript import equals declaration is not supported in strip-only mode";
const EXPORT_ASSIGNMENT: &str = "TypeScript export assignment is not supported in strip-only mode";
const TYPE_ASSERTION: &str = "The angle-bracket syntax for type assertions, `<T>expr`, is not \
                              supported in type strip mode. Instead, use the 'as' syntax: \
                              `expr as T`.";

/// Modifiers that only exist in TypeScript. `static`, `async`, `get`, `set` and
/// `accessor` are JavaScript and stay.
const TYPE_MODIFIERS: &[&str] = &[
    "public",
    "private",
    "protected",
    "readonly",
    "override",
    "abstract",
    "declare",
];

struct Eraser<'s> {
    source: &'s str,
    blanks: Vec<Span>,
    /// Offsets that become `;` so that removing code does not join two statements.
    semicolons: Vec<u32>,
    unsupported: Option<&'static str>,
}

impl<'s> Eraser<'s> {
    fn blank(&mut self, span: Span) {
        if span.start < span.end {
            self.blanks.push(span);
        }
    }

    fn reject(&mut self, message: &'static str) {
        self.unsupported.get_or_insert(message);
    }

    /// Skip whitespace and comments from `offset`. Returns the next offset and whether a
    /// line break was crossed.
    fn skip_trivia(&self, mut offset: usize) -> (usize, bool) {
        let bytes = self.source.as_bytes();
        let mut newline = false;

        while offset < bytes.len() {
            match bytes[offset] {
                b'\n' | b'\r' => {
                    newline = true;
                    offset += 1;
                }
                b' ' | b'\t' | 0x0b | 0x0c => offset += 1,
                b'/' if bytes.get(offset + 1) == Some(&b'/') => {
                    while offset < bytes.len() && !matches!(bytes[offset], b'\n' | b'\r') {
                        offset += 1;
                    }
                }
                b'/' if bytes.get(offset + 1) == Some(&b'*') => {
                    let end = self.source[offset + 2..]
                        .find("*/")
                        .map_or(bytes.len(), |index| offset + 2 + index + 2);

                    newline |= self.source[offset..end].contains(['\n', '\r']);
                    offset = end;
                }
                _ => {
                    let rest = &self.source[offset..];

                    if rest.starts_with('\u{2028}') || rest.starts_with('\u{2029}') {
                        newline = true;
                        offset += 3;
                    } else if rest.starts_with('\u{a0}') || rest.starts_with('\u{feff}') {
                        offset += rest.chars().next().map_or(1, char::len_utf8);
                    } else {
                        break;
                    }
                }
            }
        }

        (offset, newline)
    }

    /// Whether the token at `offset` could continue the previous expression, so that
    /// erasing the code before it needs an explicit semicolon.
    fn starts_continuation(&self, offset: usize) -> bool {
        matches!(
            self.source.as_bytes().get(offset),
            Some(b'(' | b'[' | b'`' | b'+' | b'-' | b'/')
        )
    }

    /// Blank a whole statement, adding a semicolon when the next token would otherwise
    /// continue the preceding statement.
    fn blank_statement(&mut self, span: Span) {
        let (next, _) = self.skip_trivia(span.end as usize);

        if self.starts_continuation(next) {
            self.semicolons.push(span.start);
        }

        self.blank(span);
    }

    /// Blank the ` as T` or ` satisfies T` suffix of an expression. Like Node, a needed
    /// semicolon replaces the first character of the outermost `as` or `satisfies`.
    fn blank_suffix(&mut self, expression: Span, node: Span) {
        let (next, newline) = self.skip_trivia(node.end as usize);

        if newline && self.starts_continuation(next) {
            let (keyword, _) = self.skip_trivia(expression.end as usize);

            self.semicolons.push(keyword as u32);
        }

        self.blank(Span::new(expression.end, node.end));
    }

    /// Blank a list item and the comma that follows it.
    fn blank_list_item(&mut self, span: Span) {
        let (next, _) = self.skip_trivia(span.end as usize);
        let end = if self.source.as_bytes().get(next) == Some(&b',') {
            next + 1
        } else {
            span.end as usize
        };

        self.blank(Span::new(span.start, end as u32));
    }

    /// Blank `character` if it is the next token at or after `offset`.
    fn blank_token_after(&mut self, offset: u32, character: u8) {
        let (next, _) = self.skip_trivia(offset as usize);

        if self.source.as_bytes().get(next) == Some(&character) {
            self.blank(Span::new(next as u32, next as u32 + 1));
        }
    }

    /// Blank TypeScript modifier keywords between `start` and `end`.
    fn blank_modifiers(&mut self, start: u32, end: u32) {
        let end = end as usize;
        let mut offset = start as usize;

        while offset < end {
            let (next, _) = self.skip_trivia(offset);

            if next >= end {
                break;
            }

            let word_end = self.source[next..end]
                .find(|character: char| !(character.is_alphanumeric() || character == '_'))
                .map_or(end, |index| next + index);

            if word_end == next {
                offset = next + 1;
                continue;
            }

            if TYPE_MODIFIERS.contains(&&self.source[next..word_end]) {
                self.blank(Span::new(next as u32, word_end as u32));
            }

            offset = word_end;
        }
    }

    /// Whether a namespace body declares only types, which TypeScript does not emit.
    fn only_types(statements: &[Statement<'_>]) -> bool {
        statements.iter().all(|statement| match statement {
            Statement::TSTypeAliasDeclaration(_) | Statement::TSInterfaceDeclaration(_) => true,
            Statement::TSNamespaceDeclaration(namespace) => {
                namespace.declare || Self::namespace_body_only_types(&namespace.body)
            }
            Statement::ExportNamedDeclaration(export) => export.export_kind.is_type(),
            Statement::ExportDeclaration(export) => {
                export.declaration.declare() || export.declaration.is_type()
            }
            _ => statement.as_declaration().is_some_and(Declaration::declare),
        })
    }

    fn namespace_body_only_types(body: &oxc::ast::ast::TSNamespaceDeclarationBody<'_>) -> bool {
        match body {
            oxc::ast::ast::TSNamespaceDeclarationBody::TSModuleBlock(block) => {
                Self::only_types(&block.body)
            }
            oxc::ast::ast::TSNamespaceDeclarationBody::TSNamespaceDeclaration(inner) => {
                inner.declare || Self::namespace_body_only_types(&inner.body)
            }
        }
    }

    /// Whether a declaration disappears entirely. Rejects declarations with runtime
    /// semantics.
    fn erases_declaration(&mut self, declaration: &Declaration<'_>) -> bool {
        match declaration {
            Declaration::TSTypeAliasDeclaration(_)
            | Declaration::TSInterfaceDeclaration(_)
            | Declaration::TSGlobalDeclaration(_)
            | Declaration::TSExternalModuleDeclaration(_) => true,
            Declaration::TSEnumDeclaration(declaration) => {
                if !declaration.declare {
                    self.reject(ENUM);
                }

                true
            }
            Declaration::TSNamespaceDeclaration(declaration) => {
                if !declaration.declare && !Self::namespace_body_only_types(&declaration.body) {
                    self.reject(NAMESPACE);
                }

                true
            }
            Declaration::TSImportEqualsDeclaration(declaration) => {
                if !declaration.import_kind.is_type() {
                    self.reject(IMPORT_EQUALS);
                }

                true
            }
            Declaration::VariableDeclaration(declaration) => declaration.declare,
            Declaration::FunctionDeclaration(function) => {
                function.declare || function.body.is_none()
            }
            Declaration::ClassDeclaration(class) => class.declare,
        }
    }

    fn visit_class_member_modifiers(&mut self, decorators_end: u32, start: u32, key: Span) {
        self.blank_modifiers(decorators_end.max(start), key.start);
    }
}

fn decorators_end(decorators: &[oxc::ast::ast::Decorator<'_>]) -> u32 {
    decorators
        .iter()
        .map(|decorator| decorator.span.end)
        .max()
        .unwrap_or(0)
}

impl<'a> Visit<'a> for Eraser<'_> {
    fn visit_statement(&mut self, statement: &Statement<'a>) {
        if let Some(declaration) = statement.as_declaration()
            && self.erases_declaration(declaration)
        {
            self.blank_statement(statement.span());
            return;
        }

        walk::walk_statement(self, statement);
    }

    fn visit_export_declaration(&mut self, export: &oxc::ast::ast::ExportDeclaration<'a>) {
        if self.erases_declaration(&export.declaration) {
            self.blank_statement(export.span);
            return;
        }

        walk::walk_export_declaration(self, export);
    }

    fn visit_export_named_declaration(&mut self, export: &ExportNamedDeclaration<'a>) {
        if export.export_kind.is_type() {
            self.blank_statement(export.span);
            return;
        }

        walk::walk_export_named_declaration(self, export);
    }

    fn visit_export_from_declaration(&mut self, export: &ExportFromDeclaration<'a>) {
        if export.export_kind.is_type() {
            self.blank_statement(export.span);
            return;
        }

        walk::walk_export_from_declaration(self, export);
    }

    fn visit_export_all_declaration(&mut self, export: &oxc::ast::ast::ExportAllDeclaration<'a>) {
        if export.export_kind.is_type() {
            self.blank_statement(export.span);
        }
    }

    fn visit_export_specifier(&mut self, specifier: &ExportSpecifier<'a>) {
        if specifier.export_kind.is_type() {
            self.blank_list_item(specifier.span);
        }
    }

    fn visit_export_default_declaration(&mut self, export: &ExportDefaultDeclaration<'a>) {
        match &export.declaration {
            ExportDefaultDeclarationKind::TSInterfaceDeclaration(_) => {
                self.blank_statement(export.span);
            }
            ExportDefaultDeclarationKind::FunctionDeclaration(function)
                if function.body.is_none() =>
            {
                self.blank_statement(export.span);
            }
            _ => walk::walk_export_default_declaration(self, export),
        }
    }

    fn visit_import_declaration(&mut self, import: &ImportDeclaration<'a>) {
        if import.import_kind.is_type() {
            self.blank_statement(import.span);
            return;
        }

        for specifier in import.specifiers.iter().flatten() {
            if let ImportDeclarationSpecifier::ImportSpecifier(specifier) = specifier
                && specifier.import_kind.is_type()
            {
                self.blank_list_item(specifier.span);
            }
        }
    }

    fn visit_ts_import_equals_declaration(&mut self, declaration: &TSImportEqualsDeclaration<'a>) {
        if !declaration.import_kind.is_type() {
            self.reject(IMPORT_EQUALS);
        }
    }

    fn visit_ts_export_assignment(&mut self, _assignment: &TSExportAssignment<'a>) {
        self.reject(EXPORT_ASSIGNMENT);
    }

    fn visit_ts_type_annotation(&mut self, annotation: &TSTypeAnnotation<'a>) {
        self.blank(annotation.span);
    }

    fn visit_ts_type_parameter_declaration(&mut self, parameters: &TSTypeParameterDeclaration<'a>) {
        self.blank(parameters.span);
    }

    fn visit_ts_type_parameter_instantiation(
        &mut self,
        arguments: &TSTypeParameterInstantiation<'a>,
    ) {
        self.blank(arguments.span);
    }

    fn visit_ts_as_expression(&mut self, expression: &TSAsExpression<'a>) {
        self.blank_suffix(expression.expression.span(), expression.span);
        self.visit_expression(&expression.expression);
    }

    fn visit_ts_satisfies_expression(&mut self, expression: &TSSatisfiesExpression<'a>) {
        self.blank_suffix(expression.expression.span(), expression.span);
        self.visit_expression(&expression.expression);
    }

    fn visit_ts_non_null_expression(&mut self, expression: &TSNonNullExpression<'a>) {
        let end = expression.span.end;

        self.blank(Span::new(end - 1, end));
        self.visit_expression(&expression.expression);
    }

    fn visit_ts_type_assertion(&mut self, _assertion: &TSTypeAssertion<'a>) {
        self.reject(TYPE_ASSERTION);
    }

    fn visit_function(&mut self, function: &Function<'a>, flags: ScopeFlags) {
        if let Some(this_param) = &function.this_param {
            self.blank_list_item(this_param.span);
        }

        walk::walk_function(self, function, flags);
    }

    fn visit_formal_parameter(&mut self, parameter: &FormalParameter<'a>) {
        if parameter.accessibility.is_some() || parameter.readonly || parameter.r#override {
            self.reject(PARAMETER_PROPERTY);
        }

        if parameter.optional {
            self.blank_token_after(parameter.pattern.span().end, b'?');
        }

        walk::walk_formal_parameter(self, parameter);
    }

    fn visit_variable_declarator(&mut self, declarator: &VariableDeclarator<'a>) {
        if declarator.definite {
            self.blank_token_after(declarator.id.span().end, b'!');
        }

        walk::walk_variable_declarator(self, declarator);
    }

    fn visit_class(&mut self, class: &Class<'a>) {
        if class.r#abstract {
            let start = decorators_end(&class.decorators).max(class.span.start);

            self.blank_modifiers(start, class.span.start.max(start) + 8);
        }

        if let (Some(first), Some(last)) = (class.implements.first(), class.implements.last()) {
            let keyword = self.source[..first.span.start as usize]
                .rfind("implements")
                .map_or(first.span.start, |index| index as u32);

            self.blank(Span::new(keyword, last.span.end));
        }

        if let Some(id) = &class.id {
            self.visit_binding_identifier(id);
        }

        if let Some(parameters) = &class.type_parameters {
            self.visit_ts_type_parameter_declaration(parameters);
        }

        if let Some(heritage) = &class.heritage {
            self.visit_expression(&heritage.expression);

            if let Some(arguments) = &heritage.type_arguments {
                self.visit_ts_type_parameter_instantiation(arguments);
            }
        }

        for element in &class.body.body {
            self.visit_class_element_for_strip(element);
        }
    }
}

impl<'a> Eraser<'_> {
    fn visit_class_element_for_strip(&mut self, element: &ClassElement<'a>) {
        match element {
            ClassElement::TSIndexSignature(signature) => self.blank(signature.span),
            ClassElement::MethodDefinition(method) => {
                let abstract_method =
                    method.r#type == MethodDefinitionType::TSAbstractMethodDefinition;

                if abstract_method || method.value.body.is_none() {
                    self.blank(method.span);
                    return;
                }

                let start = decorators_end(&method.decorators);

                self.visit_class_member_modifiers(start, method.span.start, method.key.span());

                if method.optional {
                    self.blank_token_after(method.key.span().end, b'?');
                }

                for decorator in &method.decorators {
                    self.visit_decorator(decorator);
                }

                self.visit_property_key(&method.key);
                self.visit_function(&method.value, ScopeFlags::Function);
            }
            ClassElement::PropertyDefinition(property) => {
                let abstract_property =
                    property.r#type == PropertyDefinitionType::TSAbstractPropertyDefinition;

                if abstract_property || property.declare {
                    self.blank(property.span);
                    return;
                }

                let start = decorators_end(&property.decorators);

                self.visit_class_member_modifiers(start, property.span.start, property.key.span());

                if property.optional {
                    self.blank_token_after(property.key.span().end, b'?');
                }

                if property.definite {
                    self.blank_token_after(property.key.span().end, b'!');
                }

                walk::walk_property_definition(self, property);
            }
            ClassElement::AccessorProperty(property) => {
                let start = decorators_end(&property.decorators);

                self.visit_class_member_modifiers(start, property.span.start, property.key.span());

                if property.definite {
                    self.blank_token_after(property.key.span().end, b'!');
                }

                walk::walk_accessor_property(self, property);
            }
            ClassElement::StaticBlock(block) => self.visit_static_block(block),
        }
    }
}

/// Report the first syntax error in `source`, parsed as TypeScript.
pub fn check_syntax(source: &str) -> Result<(), StripError> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::ts()).parse();

    match parsed.diagnostics.first() {
        Some(error) => Err(StripError::Invalid(error.message.to_string())),
        None => Ok(()),
    }
}

/// Replace TypeScript-only syntax in `source` with whitespace, keeping line breaks so
/// that positions in the output match the input.
pub fn strip_types(source: &str) -> Result<String, StripError> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::ts()).parse();

    if let Some(error) = parsed.diagnostics.first() {
        return Err(StripError::Invalid(error.message.to_string()));
    }

    let mut eraser = Eraser {
        source,
        blanks: Vec::new(),
        semicolons: Vec::new(),
        unsupported: None,
    };

    eraser.visit_program(&parsed.program);

    if let Some(message) = eraser.unsupported {
        return Err(StripError::Unsupported(message.to_owned()));
    }

    let mut output = source.as_bytes().to_vec();

    for span in &eraser.blanks {
        for byte in &mut output[span.start as usize..span.end as usize] {
            if !matches!(*byte, b'\n' | b'\r') {
                *byte = b' ';
            }
        }
    }

    for &offset in &eraser.semicolons {
        output[offset as usize] = b';';
    }

    // Only whole spans of the source are replaced, and every replaced byte becomes ASCII,
    // so the output is still UTF-8 even where a span covered multi-byte characters.
    Ok(String::from_utf8(output).expect("blanking keeps UTF-8 valid"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strip(source: &str) -> String {
        strip_types(source).unwrap()
    }

    #[test]
    fn blanks_annotations_and_generics() {
        assert_eq!(strip("const a: number = 1;"), "const a         = 1;");
        assert_eq!(
            strip("function f<T>(x: T, y?: string): T { return x as T; }"),
            "function f   (x   , y         )    { return x     ; }",
        );
        assert_eq!(
            strip("f<string>(1); new Map<string, number>();"),
            "f        (1); new Map                ();",
        );
        assert_eq!(
            strip("function t(this: Window, a: number) {}"),
            "function t(              a        ) {}",
        );
        assert_eq!(
            strip("let a = 1 satisfies number;"),
            "let a = 1                 ;"
        );
        assert_eq!(strip("let x!: number;"), "let x         ;");
    }

    #[test]
    fn removes_type_only_statements_and_specifiers() {
        assert_eq!(
            strip("interface A { x: number }\ntype B = string;\nlet c = d!;"),
            "                         \n                \nlet c = d ;",
        );
        assert_eq!(
            strip(
                "import type { X } from \"x\";\nimport { type Y, z } from \"y\";\nexport type { X };"
            ),
            "                           \nimport {         z } from \"y\";\n                  ",
        );
        assert_eq!(strip("export { type A, b }"), "export {         b }");
        assert_eq!(
            strip("function o(a: string): void;\nfunction o(a: any) {}"),
            "                            \nfunction o(a     ) {}",
        );
        assert_eq!(
            strip("export declare const x: 1; export declare function f(): void;"),
            " ".repeat(61),
        );
        assert_eq!(strip("namespace N { type A = 1 }"), " ".repeat(26));
    }

    #[test]
    fn strips_class_syntax() {
        assert_eq!(
            strip("export abstract class A {}"),
            "export          class A {}"
        );
        assert_eq!(
            strip("abstract class D { abstract f(): void }"),
            "         class D {                    }",
        );
        assert_eq!(
            strip("class Y { a!: number; b?: string }"),
            "class Y { a         ; b          }",
        );
        assert_eq!(
            strip("class R { public static async *m?() {} }"),
            "class R {        static async *m () {} }",
        );
        assert_eq!(
            strip(
                "class C<T> extends B<T> implements I, J<T> { private readonly x = 1; [k: string]: any }"
            ),
            "class C    extends B                       {                  x = 1;                  }",
        );
    }

    #[test]
    fn inserts_semicolons_where_erasure_would_join_statements() {
        assert_eq!(
            strip("let a = b\ntype X = 1\n(c)"),
            "let a = b\n;         \n(c)",
        );
        assert_eq!(
            strip("let u = x as unknown as string\n(y)"),
            "let u = x            ;        \n(y)",
        );
        assert_eq!(strip("let a = b!\n(c)"), "let a = b \n(c)");
    }

    #[test]
    fn rejects_syntax_with_runtime_semantics() {
        let unsupported = |source: &str| match strip_types(source) {
            Err(StripError::Unsupported(message)) => message,
            other => panic!("{source}: {other:?}"),
        };

        assert_eq!(unsupported("enum E { A }"), ENUM);
        assert_eq!(unsupported("const enum Z {}"), ENUM);
        assert_eq!(unsupported("namespace N { export const a = 1 }"), NAMESPACE);
        assert_eq!(
            unsupported("class P { constructor(private a: number) {} }"),
            PARAMETER_PROPERTY
        );
        assert_eq!(unsupported("import x = require(\"x\");"), IMPORT_EQUALS);
        assert_eq!(unsupported("export = 1;"), EXPORT_ASSIGNMENT);
        assert_eq!(unsupported("let v = <number>w;"), TYPE_ASSERTION);
        assert_eq!(strip("declare enum Q {}"), " ".repeat(17));
        assert_eq!(strip("import type A = require(\"a\");"), " ".repeat(29));
    }

    #[test]
    fn reports_parse_errors() {
        assert!(matches!(
            strip_types("let bad: = 1"),
            Err(StripError::Invalid(_))
        ));
    }
}
