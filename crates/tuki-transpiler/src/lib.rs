//! Oxc integration shared by runtime TypeScript and build-time built-in compilation.

use std::{fmt, path::Path};

use oxc::{
    allocator::Allocator,
    ast::ast::{
        Decorator, Statement, TSExportAssignment, TSImportEqualsDeclaration, TSModuleReference,
    },
    ast_visit::Visit,
    codegen::{Codegen, CodegenOptions},
    diagnostics::OxcDiagnostic,
    parser::Parser,
    semantic::SemanticBuilder,
    span::SourceType,
    transformer::{JsxOptions, TransformOptions, Transformer},
};
use oxc_sourcemap::SourceMap;

pub use oxc::transformer::{JsxOptions as JsxTransformOptions, JsxRuntime};

#[derive(Clone, Copy, Debug, Default)]
pub enum SourceLanguage {
    #[default]
    TypeScript,
    Tsx,
    Jsx,
}

#[derive(Default)]
pub struct TranspileOptions {
    pub language: SourceLanguage,
    /// JSX requires an explicit runtime choice; it is never enabled implicitly.
    pub jsx: Option<JsxTransformOptions>,
}

pub struct TranspiledSource {
    pub javascript: String,
    pub source_map: SourceMap<'static>,
}

#[derive(Debug)]
pub struct TranspileError(pub Vec<String>);

impl fmt::Display for TranspileError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0.join("\n"))
    }
}

impl std::error::Error for TranspileError {}

#[derive(Default)]
struct UnsupportedSyntax(Vec<OxcDiagnostic>);

impl<'a> Visit<'a> for UnsupportedSyntax {
    fn visit_decorator(&mut self, decorator: &Decorator<'a>) {
        self.0.push(
            OxcDiagnostic::error(
                "Decorators are not supported; no decorator semantics have been selected",
            )
            .with_label(decorator.span),
        );
    }

    fn visit_ts_export_assignment(&mut self, assignment: &TSExportAssignment<'a>) {
        self.0.push(
            OxcDiagnostic::error(
                "TypeScript export assignment requires unsupported CommonJS execution",
            )
            .with_label(assignment.span),
        );
    }

    fn visit_ts_import_equals_declaration(&mut self, import: &TSImportEqualsDeclaration<'a>) {
        if import.import_kind.is_value()
            && matches!(
                import.module_reference,
                TSModuleReference::ExternalModuleReference(_)
            )
        {
            self.0.push(
                OxcDiagnostic::error(
                    "TypeScript require import requires unsupported CommonJS execution",
                )
                .with_label(import.span),
            );
        }
    }
}

fn diagnostics(
    identity: &str,
    source: &str,
    errors: impl IntoIterator<Item = OxcDiagnostic>,
) -> TranspileError {
    TranspileError(
        errors
            .into_iter()
            .map(|error| {
                let offset = error
                    .labels
                    .first()
                    .map_or(0, |label| label.offset() as usize)
                    .min(source.len());
                let prefix = &source[..source.floor_char_boundary(offset)];
                let mut line = 1;
                let mut column = 1;
                let mut previous_cr = false;

                for character in prefix.chars() {
                    match character {
                        '\n' if previous_cr => {}
                        '\r' | '\n' | '\u{2028}' | '\u{2029}' => {
                            line += 1;
                            column = 1;
                        }
                        character => column += character.len_utf16(),
                    }

                    previous_cr = character == '\r';
                }

                let message = format!("{identity}:{line}:{column}: {}", error.message);

                format!("{message}\n{}", error.render_with_source_code(source))
            })
            .collect(),
    )
}

pub fn transpile(
    source: &str,
    identity: &str,
    options: &TranspileOptions,
) -> Result<TranspiledSource, TranspileError> {
    if !matches!(options.language, SourceLanguage::TypeScript) && options.jsx.is_none() {
        return Err(TranspileError(vec![format!(
            "{identity}:1:1: JSX transformation requires explicit JSX runtime options"
        )]));
    }

    let allocator = Allocator::default();
    let source_type = match options.language {
        SourceLanguage::TypeScript => SourceType::ts(),
        SourceLanguage::Tsx => SourceType::tsx(),
        SourceLanguage::Jsx => SourceType::jsx(),
    };
    let parsed = Parser::new(&allocator, source, source_type).parse();

    if !parsed.diagnostics.is_empty() {
        return Err(diagnostics(identity, source, parsed.diagnostics));
    }

    let mut program = parsed.program;
    let mut unsupported = UnsupportedSyntax::default();

    unsupported.visit_program(&program);

    if !unsupported.0.is_empty() {
        return Err(diagnostics(identity, source, unsupported.0));
    }

    let semantic = SemanticBuilder::new_compiler()
        .with_enum_eval(true)
        .build(&program);

    if !semantic.diagnostics.is_empty() {
        return Err(diagnostics(identity, source, semantic.diagnostics));
    }

    let transform_options = TransformOptions {
        jsx: options.jsx.clone().unwrap_or_else(JsxOptions::disable),
        ..TransformOptions::default()
    };
    let transformed = Transformer::new(&allocator, Path::new(identity), &transform_options)
        .build_with_scoping(semantic.semantic.into_scoping(), &mut program);

    if !transformed.diagnostics.is_empty() {
        return Err(diagnostics(identity, source, transformed.diagnostics));
    }

    // Oxc can emit package imports for transforms that require runtime helpers.
    // Tuki does not ship that helper runtime or resolve packages in this milestone.
    if program.body.iter().any(|statement| {
        matches!(statement, Statement::ImportDeclaration(import)
            if import.span.is_empty()
                && import.source.value.starts_with("@oxc-project/runtime/"))
    }) {
        return Err(diagnostics(
            identity,
            source,
            [OxcDiagnostic::error(
                "This transformation requires the unsupported Oxc helper runtime",
            )
            .with_label(oxc::span::Span::new(0, 0))],
        ));
    }

    let generated = Codegen::new()
        .with_options(CodegenOptions {
            source_map_path: Some(identity.into()),
            ..CodegenOptions::default()
        })
        .build(&program);
    let source_map = generated.map.ok_or_else(|| {
        TranspileError(vec![format!(
            "{identity}:1:1: Oxc did not produce a source map"
        )])
    })?;
    let mut parts = source_map.into_parts();

    // Stack remapping needs positions and names, not another copy of the entire source.
    parts.source_contents = vec![None; parts.sources.len()];

    let source_map = SourceMap::from_parts(parts).into_owned();

    Ok(TranspiledSource {
        javascript: generated.code,
        source_map,
    })
}

pub mod build;
