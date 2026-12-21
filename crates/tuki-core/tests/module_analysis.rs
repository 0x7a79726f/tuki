use tuki_core::module_loader::{
    analysis::{MediaType, ModuleAnalysis, ModuleFormat, Transformation},
    source::{SourceMetadata, SourceOrigin},
};

#[test]
fn extensions_identify_source_language_independently_of_execution_format() {
    let cases = [
        (
            "file.js",
            MediaType::JavaScript,
            ModuleFormat::Esm,
            Transformation::None,
        ),
        (
            "file.mjs",
            MediaType::JavaScript,
            ModuleFormat::Esm,
            Transformation::None,
        ),
        (
            "file.cjs",
            MediaType::JavaScript,
            ModuleFormat::CommonJs,
            Transformation::None,
        ),
        (
            "file.ts",
            MediaType::TypeScript,
            ModuleFormat::Esm,
            Transformation::TypeScript,
        ),
        (
            "file.mts",
            MediaType::TypeScript,
            ModuleFormat::Esm,
            Transformation::TypeScript,
        ),
        (
            "file.cts",
            MediaType::TypeScript,
            ModuleFormat::CommonJs,
            Transformation::TypeScript,
        ),
        (
            "file.jsx",
            MediaType::Jsx,
            ModuleFormat::Esm,
            Transformation::Jsx,
        ),
        (
            "file.tsx",
            MediaType::Tsx,
            ModuleFormat::Esm,
            Transformation::TypeScriptJsx,
        ),
        (
            "file.json",
            MediaType::Json,
            ModuleFormat::Data,
            Transformation::None,
        ),
        (
            "file.yaml",
            MediaType::Yaml,
            ModuleFormat::Data,
            Transformation::None,
        ),
        (
            "file.yml",
            MediaType::Yaml,
            ModuleFormat::Data,
            Transformation::None,
        ),
        (
            "file.txt",
            MediaType::Text,
            ModuleFormat::Data,
            Transformation::None,
        ),
        (
            "file.text",
            MediaType::Text,
            ModuleFormat::Data,
            Transformation::None,
        ),
        (
            "file.wasm",
            MediaType::WebAssembly,
            ModuleFormat::Data,
            Transformation::None,
        ),
        (
            "file.d.ts",
            MediaType::TypeScriptDeclaration,
            ModuleFormat::Esm,
            Transformation::None,
        ),
        (
            "file.d.mts",
            MediaType::TypeScriptDeclaration,
            ModuleFormat::Esm,
            Transformation::None,
        ),
        (
            "file.d.cts",
            MediaType::TypeScriptDeclaration,
            ModuleFormat::CommonJs,
            Transformation::None,
        ),
        (
            "file.TS",
            MediaType::TypeScript,
            ModuleFormat::Esm,
            Transformation::TypeScript,
        ),
        (
            "file.unknown",
            MediaType::Unknown,
            ModuleFormat::Data,
            Transformation::None,
        ),
        (
            "file",
            MediaType::Unknown,
            ModuleFormat::Data,
            Transformation::None,
        ),
    ];

    for (identity, media_type, format, transformation) in cases {
        let analysis = ModuleAnalysis::new(identity, None);

        assert_eq!(analysis.media_type, media_type, "{identity}");
        assert_eq!(analysis.format, format, "{identity}");
        assert_eq!(analysis.transformation, transformation, "{identity}");
        assert_eq!(
            analysis.should_transpile(),
            transformation != Transformation::None
        );
    }
}

#[test]
fn mime_metadata_does_not_conflate_language_with_format() {
    let typescript = ModuleAnalysis::new("file.js", Some(" text/typescript; charset=UTF-8 "));
    let commonjs = ModuleAnalysis::new("file.cts", Some("APPLICATION/JAVASCRIPT"));
    let unknown_mime = ModuleAnalysis::new("file.ts", Some("application/unknown"));

    assert_eq!(typescript.media_type, MediaType::TypeScript);
    assert_eq!(typescript.format, ModuleFormat::Esm);
    assert_eq!(commonjs.media_type, MediaType::JavaScript);
    assert_eq!(commonjs.format, ModuleFormat::CommonJs);
    assert_eq!(unknown_mime.media_type, MediaType::TypeScript);

    for (mime, media) in [
        ("application/json", MediaType::Json),
        ("text/yaml", MediaType::Yaml),
        ("application/wasm", MediaType::WebAssembly),
        ("text/plain", MediaType::Text),
        ("text/jsx", MediaType::Jsx),
        ("text/tsx", MediaType::Tsx),
    ] {
        assert_eq!(ModuleAnalysis::new("file", Some(mime)).media_type, media);
    }
}

#[test]
fn recognized_unsupported_modules_are_rejected_explicitly() {
    for (identity, message) in [
        ("file.d.ts", "declaration"),
        ("file.d.cts", "declaration"),
        ("file.yaml", "Yaml"),
        ("file.txt", "Text"),
        ("file.wasm", "WebAssembly"),
    ] {
        let error = ModuleAnalysis::new(identity, None).validate().unwrap_err();

        assert!(error.contains(message), "{identity}: {error}");
    }
}

#[test]
fn jsx_sources_are_accepted() {
    for identity in ["file.jsx", "file.tsx"] {
        let analysis = ModuleAnalysis::new(identity, None);

        assert_eq!(analysis.format, ModuleFormat::Esm, "{identity}");
        assert!(analysis.validate().is_ok(), "{identity}");
    }
}

#[test]
fn commonjs_sources_are_accepted() {
    for identity in ["file.cjs", "file.cts"] {
        let analysis = ModuleAnalysis::new(identity, None);

        assert_eq!(analysis.format, ModuleFormat::CommonJs, "{identity}");
        assert!(analysis.validate().is_ok(), "{identity}");
    }
}

#[test]
fn default_embedded_entrypoint_is_javascript_but_explicit_unknown_media_is_not() {
    let default = SourceMetadata {
        identity: "tuki:main",
        origin: SourceOrigin::Memory,
        content_type: None,
    };
    let explicit = SourceMetadata {
        identity: "/script.unknown",
        ..default
    };

    assert_eq!(default.analyze().media_type, MediaType::JavaScript);
    assert_eq!(explicit.analyze().media_type, MediaType::Unknown);
}

#[test]
fn package_type_changes_format_without_changing_media_or_transformation() {
    use std::path::Path;
    use tuki_core::module_loader::analysis::PackageType;

    for (name, package_type, format) in [
        (
            "file.js",
            Some(PackageType::CommonJs),
            ModuleFormat::CommonJs,
        ),
        (
            "file.ts",
            Some(PackageType::CommonJs),
            ModuleFormat::CommonJs,
        ),
        ("file.mjs", Some(PackageType::CommonJs), ModuleFormat::Esm),
        ("file.mts", Some(PackageType::CommonJs), ModuleFormat::Esm),
        (
            "file.cjs",
            Some(PackageType::Module),
            ModuleFormat::CommonJs,
        ),
        (
            "file.cts",
            Some(PackageType::Module),
            ModuleFormat::CommonJs,
        ),
        // Without a package type, syntax analysis chooses the format.
        ("file.js", None, ModuleFormat::Ambiguous),
        ("node_modules/pkg/file.js", None, ModuleFormat::Ambiguous),
        ("node_modules/pkg/file.ts", None, ModuleFormat::Ambiguous),
    ] {
        let original = ModuleAnalysis::new(name, None);
        let analyzed = original.with_package_type(Path::new(name), package_type);

        assert_eq!(analyzed.format, format, "{name}");
        assert_eq!(analyzed.media_type, original.media_type, "{name}");
        assert_eq!(analyzed.transformation, original.transformation, "{name}");
    }

    assert!(ModuleAnalysis::new("config.json", None).validate().is_ok());
}

#[test]
fn extensionless_files_are_javascript_but_unknown_extensions_stay_unsupported() {
    use std::path::Path;
    use tuki_core::module_loader::analysis::PackageType;

    let metadata = SourceMetadata {
        identity: "/node_modules/.pnpm/typescript@7.0.2/node_modules/typescript/bin/tsc",
        origin: SourceOrigin::File,
        content_type: None,
    };
    let analysis = metadata.analyze();
    assert_eq!(analysis.media_type, MediaType::JavaScript);
    assert_eq!(analysis.transformation, Transformation::None);
    assert_eq!(
        analysis
            .with_package_type(Path::new(metadata.identity), Some(PackageType::Module))
            .format,
        ModuleFormat::Esm
    );
    assert_eq!(
        analysis
            .with_package_type(Path::new(metadata.identity), Some(PackageType::CommonJs))
            .format,
        ModuleFormat::CommonJs
    );
    assert_eq!(
        analysis
            .with_package_type(Path::new(metadata.identity), None)
            .format,
        ModuleFormat::Ambiguous
    );

    for identity in [
        "/bin/launcher.unknown",
        "/bin/launcher.txt",
        "/bin/launcher.wasm",
    ] {
        let source = SourceMetadata {
            identity,
            origin: SourceOrigin::File,
            content_type: None,
        };
        assert!(source.analyze().validate().is_err(), "{identity}");
    }
}
