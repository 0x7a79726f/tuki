//! The files an application loads, which `tuki compile` embeds in an executable.
//!
//! Collection resolves literal specifiers with the runtime's own resolver, so the
//! files found are the files the application loads when it runs.

use std::{
    collections::{HashSet, VecDeque},
    path::PathBuf,
};

use super::{
    analysis::MediaType,
    identity,
    resolver::{ModuleResolution, ResolveMode},
    source::{SourceMetadata, SourceOrigin},
    syntax::{self, DependencyKind},
    webassembly,
};
use crate::types::Result;

/// A dependency that did not resolve, such as an optional `require()`.
#[derive(Clone, Debug)]
pub struct UnresolvedDependency {
    pub referrer: PathBuf,
    pub specifier: String,
    pub kind: DependencyKind,
    pub reason: String,
}

#[derive(Clone, Debug, Default)]
pub struct ModuleGraph {
    /// Modules reached from the entrypoints, in the order they were found. The paths
    /// have their links resolved.
    pub modules: Vec<PathBuf>,
    /// Other files that modules refer to with `new URL(..., import.meta.url)`.
    pub files: Vec<PathBuf>,
    pub unresolved: Vec<UnresolvedDependency>,
}

fn parses(media_type: MediaType) -> bool {
    matches!(
        media_type,
        MediaType::JavaScript | MediaType::TypeScript | MediaType::Jsx | MediaType::Tsx
    )
}

fn media_type(identity: &str) -> MediaType {
    SourceMetadata {
        identity,
        origin: SourceOrigin::File,
        content_type: None,
    }
    .analyze()
    .media_type
}

pub(crate) fn collect(
    resolution: &ModuleResolution,
    entrypoints: &[PathBuf],
) -> Result<ModuleGraph> {
    let vfs = resolution.vfs().map(|vfs| &**vfs);
    let mut graph = ModuleGraph::default();
    let mut seen = HashSet::new();
    let mut files = HashSet::new();
    let mut queue = VecDeque::new();

    for entrypoint in entrypoints {
        let path = entrypoint.to_string_lossy();
        let identity = resolution.resolve(
            "tuki:main",
            &identity::source_identity(vfs, &path, true)?,
            ResolveMode::Import,
            false,
        )?;

        if seen.insert(identity.clone()) {
            queue.push_back(identity);
        }
    }

    while let Some(module) = queue.pop_front() {
        let path = identity::file_path(&module)?;
        let media_type = media_type(&module);

        graph.modules.push(path.clone());

        if !parses(media_type) || webassembly::is_webassembly(resolution, &module) {
            continue;
        }

        // A file that is not UTF-8 text cannot be a JavaScript module.
        let Ok(text) = oxc_resolver::FileSystem::read_to_string(resolution.files(), &path) else {
            continue;
        };
        let Some(dependencies) = syntax::dependencies(&text, &path) else {
            continue;
        };

        for dependency in dependencies {
            let unresolved = |reason: String| UnresolvedDependency {
                referrer: path.clone(),
                specifier: dependency.specifier.clone(),
                kind: dependency.kind,
                reason,
            };
            let mode = match dependency.kind {
                DependencyKind::Require => ResolveMode::Require,
                DependencyKind::Import | DependencyKind::DynamicImport => ResolveMode::Import,
                DependencyKind::Url => {
                    let target = tuki_url_native::Url::parse(&dependency.specifier, Some(&module))
                        .ok()
                        .filter(|url| url.protocol() == "file:")
                        .and_then(|url| {
                            if let Ok(path) = identity::file_path(url.as_str()) {
                                resolution.files().note_links(&path);
                            }

                            identity::canonical_url(vfs, url, true).ok()
                        })
                        .and_then(|url| Some((identity::file_path(&url).ok()?, url)));

                    match target {
                        // A directory URL is usually the base of other URLs and can name
                        // the whole project, so directories are only embedded when they
                        // are included explicitly.
                        Some((path, _)) if resolution.files().is_dir(&path) => {}
                        // Workers are modules. Their dependencies belong to the graph too.
                        Some((_, url)) if parses(self::media_type(&url)) => {
                            if seen.insert(url.clone()) {
                                queue.push_back(url);
                            }
                        }
                        Some((path, _)) => {
                            if files.insert(path.clone()) {
                                graph.files.push(path);
                            }
                        }
                        None => graph
                            .unresolved
                            .push(unresolved("The file does not exist".into())),
                    }

                    continue;
                }
            };

            match resolution.resolve(&module, &dependency.specifier, mode, false) {
                Ok(target) if target.starts_with("file:") => {
                    if seen.insert(target.clone()) {
                        queue.push_back(target);
                    }
                }
                // A built-in module.
                Ok(_) => {}
                Err(error) => graph.unresolved.push(unresolved(error.message)),
            }
        }
    }

    Ok(graph)
}
