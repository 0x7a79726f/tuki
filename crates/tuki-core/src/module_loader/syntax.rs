//! Source analysis used by module format detection and ESM/CommonJS interoperability.
//!
//! Analysis parses source text with Oxc. It never executes code and never rewrites it.
//! Results describe syntax only. Callers decide which semantics apply.

use std::collections::BTreeSet;

use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Argument, ArrowFunctionExpression, AssignmentExpression, AssignmentOperator, AssignmentTarget,
    AwaitExpression, BindingPattern, CallExpression, Declaration, ExportDefaultDeclarationKind,
    Expression, ForOfStatement, Function, IdentifierReference, ImportDeclarationSpecifier,
    MemberExpression, ModuleDeclaration, ObjectExpression, ObjectMethodKind, ObjectProperty,
    ObjectPropertyKind, Program, PropertyDefinition, PropertyKey, ReturnStatement, Statement,
    StaticBlock, TSExportAssignment, TSImportEqualsDeclaration, TSModuleReference,
    VariableDeclaration, VariableDeclarationKind,
};
use oxc_ast_visit::{Visit, walk};
use oxc_parser::{ParseOptions, Parser};
use oxc_span::SourceType;
use oxc_syntax::{operator::UnaryOperator, scope::ScopeFlags};

const WRAPPER_NAMES: [&str; 5] = ["exports", "require", "module", "__filename", "__dirname"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Language {
    JavaScript,
    TypeScript,
}

impl Language {
    fn source_type(self) -> SourceType {
        match self {
            Self::JavaScript => SourceType::unambiguous(),
            Self::TypeScript => SourceType::ts().with_unambiguous(true),
        }
    }
}

/// Syntax that decides the format of a file without an explicit module type.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FormatSyntax {
    /// Import or export declarations, `import.meta`, top-level await, or top-level
    /// lexical declarations that conflict with CommonJS wrapper parameters.
    pub module_syntax: bool,
    /// References to `module`, `exports`, `require`, `__filename`, or `__dirname`.
    pub wrapper_reference: bool,
    /// TypeScript `export =` or `import x = require()` declarations.
    pub typescript_commonjs: bool,
    /// A `return` statement outside any function, which only CommonJS accepts.
    pub top_level_return: bool,
    /// The parser rejected the source. LibJS reports the final diagnostic.
    pub invalid: bool,
}

/// Whether `--eval` input runs as an ES module. Like Node, only import or export
/// declarations, `import.meta`, and top-level await select a module. Inline code runs as
/// a script rather than in a CommonJS wrapper, so declaring a wrapper name is not a
/// conflict. Invalid input runs as a script, which reports the syntax error.
pub fn eval_has_module_syntax(source: &str) -> bool {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, Language::JavaScript.source_type()).parse();

    if parsed.fatal_error || !parsed.diagnostics.is_empty() {
        return false;
    }

    let mut visitor = SyntaxVisitor::default();

    visitor.visit_program(&parsed.program);

    parsed
        .program
        .body
        .iter()
        .any(|statement| statement.as_module_declaration().is_some())
        || !parsed.module_record.import_metas.is_empty()
        || visitor.top_level_await
}

pub fn format_syntax(source: &str, language: Language) -> FormatSyntax {
    let allocator = Allocator::default();
    // A top-level return is valid in CommonJS. Accept it here and let it select that format.
    let options = ParseOptions {
        allow_return_outside_function: true,
        ..ParseOptions::default()
    };
    let parsed = Parser::new(&allocator, source, language.source_type())
        .with_options(options)
        .parse();

    if parsed.fatal_error || !parsed.diagnostics.is_empty() {
        return FormatSyntax {
            invalid: true,
            ..FormatSyntax::default()
        };
    }

    let mut visitor = SyntaxVisitor::default();

    visitor.visit_program(&parsed.program);

    let conflicting_declaration = parsed.program.body.iter().any(|statement| {
        lexical_names(statement)
            .iter()
            .any(|name| WRAPPER_NAMES.contains(&name.as_str()))
    });
    let declarations = parsed.program.body.iter().any(|statement| {
        statement
            .as_module_declaration()
            .is_some_and(|declaration| {
                !matches!(
                    declaration,
                    ModuleDeclaration::TSExportAssignment(_)
                        | ModuleDeclaration::TSNamespaceExportDeclaration(_)
                )
            })
    });

    FormatSyntax {
        module_syntax: declarations
            || !parsed.module_record.import_metas.is_empty()
            || visitor.top_level_await
            || conflicting_declaration,
        wrapper_reference: visitor.wrapper_reference,
        typescript_commonjs: visitor.typescript_commonjs,
        top_level_return: visitor.top_level_return,
        invalid: false,
    }
}

/// Static facts about an ES module used before synchronous evaluation.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModuleFacts {
    pub top_level_await: bool,
    /// Specifiers of value imports and re-exports. Type-only requests are omitted.
    pub requests: Vec<String>,
}

pub fn module_facts(source: &str, language: Language) -> Option<ModuleFacts> {
    let allocator = Allocator::default();
    let source_type = match language {
        Language::JavaScript => SourceType::mjs(),
        Language::TypeScript => SourceType::ts().with_module(true),
    };
    let parsed = Parser::new(&allocator, source, source_type).parse();

    if parsed.fatal_error {
        return None;
    }

    let mut visitor = SyntaxVisitor::default();

    visitor.visit_program(&parsed.program);

    let mut requests: Vec<String> = parsed
        .module_record
        .requested_modules
        .iter()
        .filter(|(_, requests)| requests.iter().any(|request| !request.is_type))
        .map(|(specifier, _)| specifier.to_string())
        .collect();

    // The record is a hash map. Sorting keeps analysis deterministic.
    requests.sort_unstable();

    Some(ModuleFacts {
        top_level_await: visitor.top_level_await,
        requests,
    })
}

/// Whether ESM source refers to `require` without declaring it at module scope.
pub fn needs_module_require(source: &str) -> bool {
    if !source.contains("require") {
        return false;
    }

    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::mjs()).parse();

    if parsed.fatal_error || !parsed.diagnostics.is_empty() {
        // LibJS reports the syntax error when the module is parsed.
        return false;
    }

    let mut visitor = SyntaxVisitor::default();

    visitor.visit_program(&parsed.program);

    visitor.require_reference && !declares_module_binding(&parsed.program, "require")
}

/// Export names that Node's CommonJS export detection would find, plus re-export requests.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CommonJsExports {
    pub names: BTreeSet<String>,
    pub reexports: Vec<String>,
}

pub fn commonjs_exports(source: &str) -> CommonJsExports {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::cjs()).parse();

    if parsed.fatal_error {
        return CommonJsExports::default();
    }

    let mut visitor = ExportVisitor::default();

    visitor.visit_program(&parsed.program);
    visitor.top_level(&parsed.program);

    visitor.finish()
}

#[derive(Default)]
struct SyntaxVisitor {
    function_depth: usize,
    top_level_await: bool,
    wrapper_reference: bool,
    require_reference: bool,
    typescript_commonjs: bool,
    top_level_return: bool,
}

impl<'a> Visit<'a> for SyntaxVisitor {
    fn visit_return_statement(&mut self, statement: &ReturnStatement<'a>) {
        if self.function_depth == 0 {
            self.top_level_return = true;
        }

        walk::walk_return_statement(self, statement);
    }

    fn visit_function(&mut self, function: &Function<'a>, flags: ScopeFlags) {
        self.function_depth += 1;
        walk::walk_function(self, function, flags);
        self.function_depth -= 1;
    }

    fn visit_arrow_function_expression(&mut self, function: &ArrowFunctionExpression<'a>) {
        self.function_depth += 1;
        walk::walk_arrow_function_expression(self, function);
        self.function_depth -= 1;
    }

    fn visit_static_block(&mut self, block: &StaticBlock<'a>) {
        self.function_depth += 1;
        walk::walk_static_block(self, block);
        self.function_depth -= 1;
    }

    fn visit_property_definition(&mut self, property: &PropertyDefinition<'a>) {
        // Computed keys evaluate in the enclosing scope. Initializers run as methods.
        if property.key.is_computed() {
            self.visit_property_key(&property.key);
        }

        if let Some(value) = &property.value {
            self.function_depth += 1;
            self.visit_expression(value);
            self.function_depth -= 1;
        }
    }

    fn visit_await_expression(&mut self, expression: &AwaitExpression<'a>) {
        if self.function_depth == 0 {
            self.top_level_await = true;
        }

        walk::walk_await_expression(self, expression);
    }

    fn visit_for_of_statement(&mut self, statement: &ForOfStatement<'a>) {
        if statement.r#await && self.function_depth == 0 {
            self.top_level_await = true;
        }

        walk::walk_for_of_statement(self, statement);
    }

    fn visit_identifier_reference(&mut self, identifier: &IdentifierReference<'a>) {
        let name = identifier.name.as_str();

        if WRAPPER_NAMES.contains(&name) {
            self.wrapper_reference = true;
        }

        if name == "require" {
            self.require_reference = true;
        }
    }

    fn visit_ts_export_assignment(&mut self, assignment: &TSExportAssignment<'a>) {
        self.typescript_commonjs = true;
        walk::walk_ts_export_assignment(self, assignment);
    }

    fn visit_ts_import_equals_declaration(&mut self, import: &TSImportEqualsDeclaration<'a>) {
        if matches!(
            import.module_reference,
            TSModuleReference::ExternalModuleReference(_)
        ) {
            self.typescript_commonjs = true;
        }

        walk::walk_ts_import_equals_declaration(self, import);
    }
}

fn binding_names(pattern: &BindingPattern<'_>, names: &mut Vec<String>) {
    names.extend(
        pattern
            .get_binding_identifiers()
            .into_iter()
            .map(|identifier| identifier.name.to_string()),
    );
}

fn variable_names(declaration: &VariableDeclaration<'_>, names: &mut Vec<String>) {
    for declarator in &declaration.declarations {
        binding_names(&declarator.id, names);
    }
}

fn declaration_names(declaration: &Declaration<'_>, names: &mut Vec<String>) {
    match declaration {
        Declaration::VariableDeclaration(declaration) => variable_names(declaration, names),
        Declaration::FunctionDeclaration(function) => {
            names.extend(function.id.iter().map(|id| id.name.to_string()));
        }
        Declaration::ClassDeclaration(class) => {
            names.extend(class.id.iter().map(|id| id.name.to_string()));
        }
        _ => {}
    }
}

/// Lexical declarations at the top level of a script. They conflict with the wrapper.
fn lexical_names(statement: &Statement<'_>) -> Vec<String> {
    let mut names = Vec::new();

    match statement {
        Statement::VariableDeclaration(declaration)
            if declaration.kind != VariableDeclarationKind::Var =>
        {
            variable_names(declaration, &mut names);
        }
        Statement::ClassDeclaration(class) => {
            names.extend(class.id.iter().map(|id| id.name.to_string()));
        }
        _ => {}
    }

    names
}

/// Module-scope bindings, including `var` declarations hoisted out of nested blocks.
fn declares_module_binding(program: &Program<'_>, name: &str) -> bool {
    let mut names = Vec::new();

    for statement in &program.body {
        match statement {
            Statement::ImportDeclaration(import) => {
                for specifier in import.specifiers.iter().flatten() {
                    let local = match specifier {
                        ImportDeclarationSpecifier::ImportSpecifier(specifier) => &specifier.local,
                        ImportDeclarationSpecifier::ImportDefaultSpecifier(specifier) => {
                            &specifier.local
                        }
                        ImportDeclarationSpecifier::ImportNamespaceSpecifier(specifier) => {
                            &specifier.local
                        }
                    };

                    names.push(local.name.to_string());
                }
            }
            Statement::ExportDeclaration(export) => {
                declaration_names(&export.declaration, &mut names);
            }
            Statement::ExportDefaultDeclaration(export) => match &export.declaration {
                ExportDefaultDeclarationKind::FunctionDeclaration(function) => {
                    names.extend(function.id.iter().map(|id| id.name.to_string()));
                }
                ExportDefaultDeclarationKind::ClassDeclaration(class) => {
                    names.extend(class.id.iter().map(|id| id.name.to_string()));
                }
                _ => {}
            },
            statement => {
                if let Some(declaration) = statement.as_declaration() {
                    declaration_names(declaration, &mut names);
                }
            }
        }
    }

    if names.iter().any(|declared| declared == name) {
        return true;
    }

    let mut hoisted = HoistedVars::default();

    hoisted.visit_program(program);

    hoisted.names.iter().any(|declared| declared == name)
}

#[derive(Default)]
struct HoistedVars {
    names: Vec<String>,
}

impl<'a> Visit<'a> for HoistedVars {
    fn visit_function(&mut self, _: &Function<'a>, _: ScopeFlags) {}

    fn visit_arrow_function_expression(&mut self, _: &ArrowFunctionExpression<'a>) {}

    fn visit_static_block(&mut self, _: &StaticBlock<'a>) {}

    fn visit_property_definition(&mut self, _: &PropertyDefinition<'a>) {}

    fn visit_expression(&mut self, _: &Expression<'a>) {}

    fn visit_variable_declaration(&mut self, declaration: &VariableDeclaration<'a>) {
        if declaration.kind == VariableDeclarationKind::Var {
            variable_names(declaration, &mut self.names);
        }
    }
}

// Export detection follows the grammar of `cjs-module-lexer`, which Node uses to name the
// exports of CommonJS modules imported from ESM. The lexer works on tokens rather than an
// AST. The rules below accept the same constructs and stop where the lexer stops.

#[derive(Default)]
struct ExportVisitor {
    exports: CommonJsExports,
    /// Names found only through `Object.defineProperty`.
    defined: BTreeSet<String>,
    /// Names whose `Object.defineProperty` descriptor has an unsupported getter. These
    /// remove defined names but not names assigned through `exports.name =`.
    unsafe_getters: BTreeSet<String>,
}

impl ExportVisitor {
    fn add_name(&mut self, name: &str) {
        self.exports.names.insert(name.to_owned());
    }

    fn add_reexport(&mut self, specifier: &str) {
        if !self
            .exports
            .reexports
            .iter()
            .any(|known| known == specifier)
        {
            self.exports.reexports.push(specifier.to_owned());
        }
    }

    fn finish(mut self) -> CommonJsExports {
        for name in self.defined.difference(&self.unsafe_getters) {
            self.exports.names.insert(name.clone());
        }

        self.exports.names.remove("default");

        self.exports
    }

    /// `module.exports = { ... }`. Detection keeps the names read so far and stops at the
    /// first property the lexer cannot read.
    fn object_literal(&mut self, object: &ObjectExpression<'_>) {
        for property in &object.properties {
            match property {
                ObjectPropertyKind::SpreadProperty(spread) => {
                    if let Some(specifier) = require_call(&spread.argument) {
                        self.add_reexport(&specifier);
                    } else if !matches!(spread.argument, Expression::Identifier(_)) {
                        return;
                    }
                }
                ObjectPropertyKind::MethodProperty(method) => {
                    // The lexer reads one identifier and stops at the next token, so it keeps
                    // `name` from `name() {}` and the `async` keyword from async methods.
                    let keyword = match method.kind {
                        ObjectMethodKind::Get | ObjectMethodKind::Set => None,
                        ObjectMethodKind::Method if method.value.r#async => Some("async"),
                        ObjectMethodKind::Method if method.value.generator => None,
                        ObjectMethodKind::Method => match &method.key {
                            PropertyKey::StaticIdentifier(identifier) => {
                                Some(identifier.name.as_str())
                            }
                            _ => None,
                        },
                    };

                    if let Some(name) = keyword {
                        self.add_name(name);
                    }

                    return;
                }
                ObjectPropertyKind::ObjectProperty(property) => {
                    let Some(name) = literal_key(&property.key) else {
                        return;
                    };

                    if property.shorthand {
                        self.add_name(&name);
                        continue;
                    }

                    match &property.value {
                        value if is_identifier_token(value) => self.add_name(&name),
                        value if leading_require(value).is_some() => {
                            self.add_name(&name);

                            if let Some(specifier) = leading_require(value) {
                                self.add_reexport(&specifier);
                            }

                            return;
                        }
                        value if starts_with_identifier(value) => {
                            self.add_name(&name);

                            return;
                        }
                        _ => return,
                    }
                }
            }
        }
    }

    /// `Object.defineProperty(exports, 'name', descriptor)`.
    fn define_property(&mut self, call: &CallExpression<'_>) {
        let Some(name) = string_argument(call.arguments.get(1)) else {
            return;
        };

        match call.arguments.get(2).and_then(Argument::as_expression) {
            Some(Expression::ObjectExpression(descriptor)) => match descriptor_kind(descriptor) {
                Descriptor::Value => {
                    self.defined.insert(name);
                }
                Descriptor::Getter if call.arguments.len() == 3 => {
                    self.defined.insert(name);
                }
                Descriptor::Getter | Descriptor::Unsupported => {
                    self.unsafe_getters.insert(name);
                }
            },
            _ => {
                self.unsafe_getters.insert(name);
            }
        }
    }

    /// Re-export forms the lexer only recognizes outside nested braces and parentheses.
    fn top_level(&mut self, program: &Program<'_>) {
        let mut required: Vec<(&str, String)> = Vec::new();

        for statement in &program.body {
            match statement {
                Statement::VariableDeclaration(declaration) => {
                    for declarator in &declaration.declarations {
                        if let (BindingPattern::BindingIdentifier(identifier), Some(init)) =
                            (&declarator.id, &declarator.init)
                            && let Some(specifier) = star_binding_specifier(init)
                        {
                            required.push((identifier.name.as_str(), specifier));
                        }
                    }
                }
                Statement::ExpressionStatement(statement) => {
                    let Expression::CallExpression(call) = &statement.expression else {
                        continue;
                    };

                    if let Some(specifier) = export_star(call) {
                        self.add_reexport(&specifier);
                    } else if let Some(binding) = keys_reexport(call) {
                        let specifier = required
                            .iter()
                            .rev()
                            .find(|(name, _)| *name == binding)
                            .map(|(_, specifier)| specifier.clone());

                        if let Some(specifier) = specifier {
                            self.add_reexport(&specifier);
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

enum Descriptor {
    Value,
    Getter,
    Unsupported,
}

/// `{ enumerable: true, value: ... }` or a getter returning an identifier or member.
fn descriptor_kind(descriptor: &ObjectExpression<'_>) -> Descriptor {
    let mut properties = descriptor.properties.iter().peekable();

    if let Some(ObjectPropertyKind::ObjectProperty(first)) = properties.peek()
        && identifier_key(first) == Some("enumerable")
    {
        if !matches!(first.value, Expression::BooleanLiteral(ref literal) if literal.value) {
            return Descriptor::Unsupported;
        }

        properties.next();

        // The lexer expects a comma and another property after `enumerable: true`.
        if properties.peek().is_none() {
            return Descriptor::Unsupported;
        }
    }

    let is_last = |properties: &mut std::iter::Peekable<_>| properties.next().is_none();

    match properties.next() {
        Some(ObjectPropertyKind::ObjectProperty(property)) => match identifier_key(property) {
            Some("value") => Descriptor::Value,
            Some("get")
                if matches!(
                    &property.value,
                    Expression::FunctionExpression(function) if is_simple_getter(function)
                ) && is_last(&mut properties) =>
            {
                Descriptor::Getter
            }
            _ => Descriptor::Unsupported,
        },
        Some(ObjectPropertyKind::MethodProperty(method))
            if method.kind == ObjectMethodKind::Method
                && matches!(
                    &method.key,
                    PropertyKey::StaticIdentifier(identifier) if identifier.name == "get"
                )
                && is_simple_getter(&method.value)
                && is_last(&mut properties) =>
        {
            Descriptor::Getter
        }
        _ => Descriptor::Unsupported,
    }
}

fn identifier_key<'a>(property: &'a ObjectProperty<'_>) -> Option<&'a str> {
    match &property.key {
        PropertyKey::StaticIdentifier(identifier) if !property.shorthand => {
            Some(identifier.name.as_str())
        }
        _ => None,
    }
}

/// `function () { return a; }`, `return a.b;` or `return a['b'];`, without parameters.
fn is_simple_getter(function: &Function<'_>) -> bool {
    if function.r#async || function.generator || !function.params.items.is_empty() {
        return false;
    }

    if function.params.rest.is_some() {
        return false;
    }

    let Some(body) = &function.body else {
        return false;
    };

    if !body.directives.is_empty() || body.statements.len() != 1 {
        return false;
    }

    let Statement::ReturnStatement(statement) = &body.statements[0] else {
        return false;
    };

    match &statement.argument {
        Some(Expression::Identifier(_)) => true,
        Some(Expression::StaticMemberExpression(member)) => {
            matches!(member.object, Expression::Identifier(_))
        }
        Some(Expression::ComputedMemberExpression(member)) => {
            matches!(member.object, Expression::Identifier(_))
                && matches!(member.expression, Expression::StringLiteral(_))
        }
        _ => false,
    }
}

/// The specifier of a `require('x')` call that starts `value`, as in `require('x').name`.
fn leading_require(value: &Expression<'_>) -> Option<String> {
    match value {
        Expression::CallExpression(call) => {
            require_call(value).or_else(|| leading_require(&call.callee))
        }
        Expression::StaticMemberExpression(member) => leading_require(&member.object),
        Expression::ComputedMemberExpression(member) => leading_require(&member.object),
        _ => None,
    }
}

/// Whether `value` is a single token that the lexer reads as an identifier. Keywords such as
/// `null` and `this` count, so SWC's `0 && (module.exports = { name: null })` hint names
/// its exports.
fn is_identifier_token(value: &Expression<'_>) -> bool {
    matches!(
        value,
        Expression::Identifier(_)
            | Expression::NullLiteral(_)
            | Expression::BooleanLiteral(_)
            | Expression::ThisExpression(_)
    )
}

/// Whether the lexer would read an identifier, including a keyword, as the first token of
/// `value`. It then keeps the property name and stops reading the object.
fn starts_with_identifier(value: &Expression<'_>) -> bool {
    match value {
        value if is_identifier_token(value) => true,
        Expression::UnaryExpression(unary) => matches!(
            unary.operator,
            UnaryOperator::Void | UnaryOperator::Typeof | UnaryOperator::Delete
        ),
        Expression::NewExpression(_)
        | Expression::AwaitExpression(_)
        | Expression::YieldExpression(_)
        | Expression::FunctionExpression(_)
        | Expression::ClassExpression(_) => true,
        Expression::CallExpression(call) => starts_with_identifier(&call.callee),
        Expression::StaticMemberExpression(member) => starts_with_identifier(&member.object),
        Expression::ComputedMemberExpression(member) => starts_with_identifier(&member.object),
        Expression::TaggedTemplateExpression(template) => starts_with_identifier(&template.tag),
        Expression::BinaryExpression(binary) => starts_with_identifier(&binary.left),
        Expression::LogicalExpression(logical) => starts_with_identifier(&logical.left),
        Expression::ConditionalExpression(conditional) => starts_with_identifier(&conditional.test),
        _ => false,
    }
}

fn literal_key(key: &PropertyKey<'_>) -> Option<String> {
    match key {
        PropertyKey::StaticIdentifier(identifier) => Some(identifier.name.to_string()),
        PropertyKey::StaticStringLiteral(literal) => literal.value.as_str().map(str::to_owned),
        _ => None,
    }
}

/// `exports` or `module.exports`.
fn is_exports_object(expression: &Expression<'_>) -> bool {
    expression.is_specific_id("exports") || is_module_exports(expression)
}

fn is_module_exports(expression: &Expression<'_>) -> bool {
    matches!(
        expression,
        Expression::StaticMemberExpression(member)
            if member.object.is_specific_id("module") && member.property.name == "exports"
    )
}

/// `exports.name` or `exports['name']`, including through `module.exports`.
fn exported_member(member: &MemberExpression<'_>) -> Option<String> {
    if !is_exports_object(member.object()) {
        return None;
    }

    match member {
        MemberExpression::StaticMemberExpression(member) => Some(member.property.name.to_string()),
        MemberExpression::ComputedMemberExpression(member) => match &member.expression {
            Expression::StringLiteral(literal) => literal.value.as_str().map(str::to_owned),
            _ => None,
        },
        MemberExpression::PrivateFieldExpression(_) => None,
    }
}

fn string_argument(argument: Option<&Argument<'_>>) -> Option<String> {
    match argument? {
        Argument::StringLiteral(literal) => literal.value.as_str().map(str::to_owned),
        _ => None,
    }
}

/// `require('specifier')`.
fn require_call(expression: &Expression<'_>) -> Option<String> {
    let Expression::CallExpression(call) = expression else {
        return None;
    };

    if call.callee.is_specific_id("require") && call.arguments.len() == 1 {
        string_argument(call.arguments.first())
    } else {
        None
    }
}

fn helper_name<'a>(callee: &'a Expression<'_>) -> Option<&'a str> {
    match callee {
        Expression::Identifier(identifier) => Some(identifier.name.as_str()),
        Expression::StaticMemberExpression(member) => Some(member.property.name.as_str()),
        _ => None,
    }
}

/// `require('x')` or Babel's `_interopRequireWildcard(require('x'))`.
fn star_binding_specifier(init: &Expression<'_>) -> Option<String> {
    if let Some(specifier) = require_call(init) {
        return Some(specifier);
    }

    let Expression::CallExpression(call) = init else {
        return None;
    };

    if helper_name(&call.callee) != Some("_interopRequireWildcard") {
        return None;
    }

    call.arguments
        .first()
        .and_then(Argument::as_expression)
        .and_then(require_call)
}

/// TypeScript's `__exportStar(require('x'), exports)` and `__export(require('x'))`.
fn export_star(call: &CallExpression<'_>) -> Option<String> {
    if !matches!(helper_name(&call.callee), Some("__exportStar" | "__export")) {
        return None;
    }

    call.arguments
        .first()
        .and_then(Argument::as_expression)
        .and_then(require_call)
}

/// Babel's `Object.keys(binding).forEach(function (key) { ... })` re-export loop. Returns
/// the binding when the loop body ends by copying each key onto the exports object.
fn keys_reexport<'a>(call: &'a CallExpression<'_>) -> Option<&'a str> {
    let Expression::StaticMemberExpression(member) = &call.callee else {
        return None;
    };

    if member.property.name != "forEach" {
        return None;
    }

    let Expression::CallExpression(keys) = &member.object else {
        return None;
    };

    if !keys.callee.is_specific_member_access("Object", "keys") {
        return None;
    }

    let Some(Expression::Identifier(binding)) =
        keys.arguments.first().and_then(Argument::as_expression)
    else {
        return None;
    };

    let Some(Expression::FunctionExpression(callback)) =
        call.arguments.first().and_then(Argument::as_expression)
    else {
        return None;
    };

    let [parameter] = callback.params.items.as_slice() else {
        return None;
    };

    let BindingPattern::BindingIdentifier(key) = &parameter.pattern else {
        return None;
    };

    let statements = &callback.body.as_ref()?.statements;

    // Both accepted loop forms start by filtering out the `default` key.
    let Some(Statement::IfStatement(filter)) = statements.first() else {
        return None;
    };

    let copy = if statements.len() == 1 {
        &filter.consequent
    } else {
        statements.last()?
    };

    copies_key(copy, binding.name.as_str(), key.name.as_str()).then_some(binding.name.as_str())
}

/// `exports[key] = binding[key]` or a `defineProperty` getter returning `binding[key]`.
fn copies_key(statement: &Statement<'_>, binding: &str, key: &str) -> bool {
    let Statement::ExpressionStatement(statement) = statement else {
        return false;
    };

    let is_binding_key = |expression: &Expression<'_>| {
        matches!(
            expression,
            Expression::ComputedMemberExpression(member)
                if member.object.is_specific_id(binding) && member.expression.is_specific_id(key)
        )
    };

    match &statement.expression {
        Expression::AssignmentExpression(assignment) => {
            assignment.operator == AssignmentOperator::Assign
                && matches!(
                    &assignment.left,
                    AssignmentTarget::ComputedMemberExpression(member)
                        if is_exports_object(&member.object) && member.expression.is_specific_id(key)
                )
                && is_binding_key(&assignment.right)
        }
        Expression::CallExpression(call) => {
            call.callee
                .is_specific_member_access("Object", "defineProperty")
                && call
                    .arguments
                    .first()
                    .and_then(Argument::as_expression)
                    .is_some_and(is_exports_object)
                && call
                    .arguments
                    .get(1)
                    .and_then(Argument::as_expression)
                    .is_some_and(|argument| argument.is_specific_id(key))
        }
        _ => false,
    }
}

impl<'a> Visit<'a> for ExportVisitor {
    fn visit_assignment_expression(&mut self, assignment: &AssignmentExpression<'a>) {
        if assignment.operator == AssignmentOperator::Assign
            && let Some(member) = assignment.left.as_member_expression()
        {
            if let Some(name) = exported_member(member) {
                self.add_name(&name);
            } else if let MemberExpression::StaticMemberExpression(target) = member
                && target.object.is_specific_id("module")
                && target.property.name == "exports"
            {
                // Each `module.exports =` replaces the re-exports found before it.
                self.exports.reexports.clear();

                match &assignment.right {
                    Expression::ObjectExpression(object) => self.object_literal(object),
                    right => {
                        if let Some(specifier) = require_call(right) {
                            self.add_reexport(&specifier);
                        }
                    }
                }
            }
        }

        walk::walk_assignment_expression(self, assignment);
    }

    fn visit_call_expression(&mut self, call: &CallExpression<'a>) {
        if call
            .callee
            .is_specific_member_access("Object", "defineProperty")
            && call
                .arguments
                .first()
                .and_then(Argument::as_expression)
                .is_some_and(is_exports_object)
        {
            self.define_property(call);
        }

        walk::walk_call_expression(self, call);
    }
}

/// How a module refers to another file, for collecting the files of an application.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DependencyKind {
    /// A static import or re-export.
    Import,
    /// `import()` or `import.meta.resolve()` with a literal specifier.
    DynamicImport,
    /// `require()` or `require.resolve()` with a literal specifier.
    Require,
    /// `new URL(literal, import.meta.url)` or `new Worker(literal)`: a path relative to
    /// the module rather than a module specifier.
    Url,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Dependency {
    pub specifier: String,
    pub kind: DependencyKind,
}

/// The files a module refers to with literal specifiers. Type-only imports are omitted.
/// Returns `None` when the source does not parse.
pub fn dependencies(source: &str, path: &std::path::Path) -> Option<Vec<Dependency>> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path)
        .unwrap_or_default()
        .with_unambiguous(true);
    let options = ParseOptions {
        allow_return_outside_function: true,
        ..ParseOptions::default()
    };
    let parsed = Parser::new(&allocator, source, source_type)
        .with_options(options)
        .parse();

    if parsed.fatal_error {
        return None;
    }

    let mut found: Vec<Dependency> = parsed
        .module_record
        .requested_modules
        .iter()
        .filter(|(_, requests)| requests.iter().any(|request| !request.is_type))
        .map(|(specifier, _)| Dependency {
            specifier: specifier.to_string(),
            kind: DependencyKind::Import,
        })
        .collect();
    let mut visitor = DependencyVisitor::default();

    visitor.visit_program(&parsed.program);
    found.append(&mut visitor.found);

    // The module record is a hash map. Sorting keeps collection deterministic.
    found.sort_unstable_by(|left, right| left.specifier.cmp(&right.specifier));
    found.dedup();

    Some(found)
}

#[derive(Default)]
struct DependencyVisitor {
    found: Vec<Dependency>,
}

impl DependencyVisitor {
    fn add(&mut self, specifier: Option<String>, kind: DependencyKind) {
        if let Some(specifier) = specifier {
            self.found.push(Dependency { specifier, kind });
        }
    }
}

fn literal_text(expression: &Expression<'_>) -> Option<String> {
    match expression {
        Expression::StringLiteral(literal) => literal.value.as_str().map(str::to_owned),
        Expression::TemplateLiteral(template) if template.expressions.is_empty() => template
            .quasis
            .first()
            .and_then(|quasi| quasi.value.cooked.as_ref())
            .and_then(|value| value.as_str().map(str::to_owned)),
        _ => None,
    }
}

fn is_import_meta(expression: &Expression<'_>) -> bool {
    matches!(expression, Expression::ImportMeta(_))
}

impl<'a> Visit<'a> for DependencyVisitor {
    fn visit_import_expression(&mut self, expression: &oxc_ast::ast::ImportExpression<'a>) {
        self.add(
            literal_text(&expression.source),
            DependencyKind::DynamicImport,
        );

        walk::walk_import_expression(self, expression);
    }

    fn visit_call_expression(&mut self, call: &CallExpression<'a>) {
        let specifier = call
            .arguments
            .first()
            .and_then(Argument::as_expression)
            .and_then(literal_text);

        match &call.callee {
            Expression::Identifier(callee) if callee.name == "require" => {
                self.add(specifier, DependencyKind::Require);
            }
            Expression::StaticMemberExpression(member) if member.property.name == "resolve" => {
                match &member.object {
                    Expression::Identifier(object) if object.name == "require" => {
                        self.add(specifier, DependencyKind::Require);
                    }
                    object if is_import_meta(object) => {
                        self.add(specifier, DependencyKind::DynamicImport);
                    }
                    _ => {}
                }
            }
            _ => {}
        }

        walk::walk_call_expression(self, call);
    }

    fn visit_new_expression(&mut self, expression: &oxc_ast::ast::NewExpression<'a>) {
        let argument = |index: usize| {
            expression
                .arguments
                .get(index)
                .and_then(Argument::as_expression)
        };

        if let Expression::Identifier(callee) = &expression.callee {
            match callee.name.as_str() {
                "URL" => {
                    let relative_to_module = argument(1).is_some_and(|base| {
                        matches!(
                            base,
                            Expression::StaticMemberExpression(member)
                                if member.property.name == "url" && is_import_meta(&member.object)
                        )
                    });

                    if relative_to_module {
                        self.add(argument(0).and_then(literal_text), DependencyKind::Url);
                    }
                }
                "Worker" => self.add(argument(0).and_then(literal_text), DependencyKind::Url),
                _ => {}
            }
        }

        walk::walk_new_expression(self, expression);
    }

    fn visit_ts_import_equals_declaration(&mut self, import: &TSImportEqualsDeclaration<'a>) {
        if let TSModuleReference::ExternalModuleReference(reference) = &import.module_reference
            && !import.import_kind.is_type()
        {
            self.add(
                reference.expression.value.as_str().map(str::to_owned),
                DependencyKind::Require,
            );
        }

        walk::walk_ts_import_equals_declaration(self, import);
    }
}

#[cfg(test)]
mod dependency_tests {
    use super::*;

    fn collect(source: &str, file: &str) -> Vec<(String, DependencyKind)> {
        dependencies(source, std::path::Path::new(file))
            .unwrap()
            .into_iter()
            .map(|dependency| (dependency.specifier, dependency.kind))
            .collect()
    }

    #[test]
    fn finds_literal_dependencies() {
        let source = r#"
            import a from './a.js';
            import type { B } from './b.js';
            export * from 'pkg';
            const c = await import(`./c.js`);
            const d = require('./d.cjs');
            const e = require.resolve('./e.json');
            const f = import.meta.resolve('./f.js');
            const g = new URL('./g.wasm', import.meta.url);
            const h = new Worker('./h.js');
            const ignored = [import(name), require(name), new URL('./x', base)];
        "#;

        assert_eq!(
            collect(source, "main.ts"),
            [
                ("./a.js".into(), DependencyKind::Import),
                ("./c.js".into(), DependencyKind::DynamicImport),
                ("./d.cjs".into(), DependencyKind::Require),
                ("./e.json".into(), DependencyKind::Require),
                ("./f.js".into(), DependencyKind::DynamicImport),
                ("./g.wasm".into(), DependencyKind::Url),
                ("./h.js".into(), DependencyKind::Url),
                ("pkg".into(), DependencyKind::Import),
            ]
        );
    }

    #[test]
    fn finds_typescript_commonjs_imports() {
        assert_eq!(
            collect("import fs = require('./fs');\nreturn;", "main.cts"),
            [("./fs".into(), DependencyKind::Require)]
        );
    }

    #[test]
    fn parses_jsx() {
        assert_eq!(
            collect("import './x.js';\nexport default <div />;", "view.jsx"),
            [("./x.js".into(), DependencyKind::Import)]
        );
    }
}
