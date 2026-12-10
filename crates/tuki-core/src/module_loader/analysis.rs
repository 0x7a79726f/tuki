use std::path::Path;

pub use oxc_resolver::PackageType;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaType {
    JavaScript,
    TypeScript,
    Jsx,
    Tsx,
    Json,
    Yaml,
    Text,
    WebAssembly,
    TypeScriptDeclaration,
    Unknown,
}

impl MediaType {
    pub fn from_path(path: &str) -> Self {
        let name = path.to_ascii_lowercase();

        if [".d.ts", ".d.mts", ".d.cts"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
        {
            return Self::TypeScriptDeclaration;
        }

        match Path::new(&name)
            .extension()
            .and_then(|value| value.to_str())
        {
            Some("js" | "mjs" | "cjs") => Self::JavaScript,
            Some("ts" | "mts" | "cts") => Self::TypeScript,
            Some("jsx") => Self::Jsx,
            Some("tsx") => Self::Tsx,
            Some("json") => Self::Json,
            Some("yaml" | "yml") => Self::Yaml,
            Some("txt" | "text") => Self::Text,
            Some("wasm") => Self::WebAssembly,
            _ => Self::Unknown,
        }
    }

    pub fn from_content_type(content_type: &str) -> Option<Self> {
        let mime = content_type.split(';').next()?.trim().to_ascii_lowercase();

        match mime.as_str() {
            "application/javascript" | "text/javascript" => Some(Self::JavaScript),
            "application/typescript" | "text/typescript" => Some(Self::TypeScript),
            "text/jsx" => Some(Self::Jsx),
            "text/tsx" => Some(Self::Tsx),
            "application/json" => Some(Self::Json),
            "application/yaml" | "text/yaml" => Some(Self::Yaml),
            "text/plain" => Some(Self::Text),
            "application/wasm" => Some(Self::WebAssembly),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModuleFormat {
    Esm,
    CommonJs,
    /// An npm dependency without an explicit package type requires syntax detection.
    Ambiguous,
    Data,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transformation {
    None,
    TypeScript,
    Jsx,
    TypeScriptJsx,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModuleAnalysis {
    pub media_type: MediaType,
    pub format: ModuleFormat,
    pub transformation: Transformation,
}

impl ModuleAnalysis {
    pub fn new(identity: &str, content_type: Option<&str>) -> Self {
        let media_type = content_type
            .and_then(MediaType::from_content_type)
            .unwrap_or_else(|| MediaType::from_path(identity));
        let extension = Path::new(identity)
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default();
        let format =
            if extension.eq_ignore_ascii_case("cjs") || extension.eq_ignore_ascii_case("cts") {
                ModuleFormat::CommonJs
            } else if matches!(
                media_type,
                MediaType::JavaScript
                    | MediaType::TypeScript
                    | MediaType::Jsx
                    | MediaType::Tsx
                    | MediaType::TypeScriptDeclaration
            ) {
                ModuleFormat::Esm
            } else {
                ModuleFormat::Data
            };
        let transformation = match media_type {
            MediaType::TypeScript => Transformation::TypeScript,
            MediaType::Jsx => Transformation::Jsx,
            MediaType::Tsx => Transformation::TypeScriptJsx,
            _ => Transformation::None,
        };

        Self {
            media_type,
            format,
            transformation,
        }
    }

    pub fn with_package_type(mut self, path: &Path, package_type: Option<PackageType>) -> Self {
        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default();

        if extension.eq_ignore_ascii_case("js") || extension.eq_ignore_ascii_case("ts") {
            self.format = match package_type {
                Some(PackageType::Module) => ModuleFormat::Esm,
                Some(PackageType::CommonJs) => ModuleFormat::CommonJs,
                None if path
                    .components()
                    .any(|part| part.as_os_str() == "node_modules") =>
                {
                    ModuleFormat::Ambiguous
                }
                None => ModuleFormat::Esm,
            };
        }

        self
    }

    pub fn should_transpile(self) -> bool {
        self.transformation != Transformation::None
    }

    pub fn validate(self) -> Result<(), String> {
        if self.media_type == MediaType::TypeScriptDeclaration {
            return Err("TypeScript declaration files cannot be executed".into());
        }

        if self.format == ModuleFormat::CommonJs {
            return Err("CommonJS execution is not supported".into());
        }

        match self.media_type {
            MediaType::JavaScript | MediaType::TypeScript | MediaType::Json => Ok(()),
            MediaType::Jsx | MediaType::Tsx => Err("JSX/TSX execution requires explicit JSX runtime configuration and is not supported yet".into()),
            media => Err(format!("ERR_UNKNOWN_FILE_EXTENSION: Unsupported module media type: {media:?}")),
        }
    }
}
