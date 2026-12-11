use std::collections::HashSet;

use proc_macro2::TokenStream;
use quote::quote;
use syn::{Ident, LitStr, Token, Type, braced, parenthesized, parse::ParseStream};

pub fn expand(input: ParseStream<'_>) -> syn::Result<TokenStream> {
    let core = crate::extension::core_path();
    let mut entries = Vec::new();
    let mut specifiers = HashSet::new();

    while !input.is_empty() {
        let namespace: Ident = input.parse()?;
        let namespace = namespace.to_string();

        let modules;
        braced!(modules in input);

        while !modules.is_empty() {
            let access = if modules.peek(Ident) {
                modules.parse::<Ident>()?
            } else {
                Ident::new("Public", modules.span())
            };

            let access_name = access.to_string();

            match access_name.as_str() {
                "Public" | "Private" | "Strict" => {}
                _ => {
                    return Err(syn::Error::new(
                        access.span(),
                        "expected Public, Private or Strict",
                    ));
                }
            }

            let name: LitStr = modules.parse()?;

            modules.parse::<Token![=>]>()?;

            let kind: Ident = modules.parse()?;

            let source;
            parenthesized!(source in modules);

            let loader = match kind.to_string().as_str() {
                "native" => {
                    let module: Type = source.parse()?;

                    quote! {
                        |ctx, name| {
                            #core::rquickjs::Module::declare_def::<#module, _>(
                                ctx.clone(),
                                name,
                            )
                        }
                    }
                }

                "js" => {
                    let path: LitStr = source.parse()?;

                    quote! {
                        |ctx, name| {
                            #core::module_loader::source::declare_builtin_script(
                                ctx,
                                name,
                                include_str!(#path),
                            )
                        }
                    }
                }

                "ts" => {
                    let path: LitStr = source.parse()?;
                    let input = std::path::Path::new(&path.value()).to_path_buf();

                    if input.is_absolute()
                        || input.components().any(|part| {
                            !matches!(
                                part,
                                std::path::Component::Normal(_) | std::path::Component::CurDir
                            )
                        })
                        || input.extension().is_none_or(|extension| extension != "ts")
                        || path.value().ends_with(".d.ts")
                    {
                        return Err(syn::Error::new(
                            path.span(),
                            "expected a relative built-in .ts path",
                        ));
                    }

                    let javascript = input
                        .with_extension("js")
                        .to_string_lossy()
                        .replace('\\', "/");
                    let source_map = input
                        .with_extension("js.map")
                        .to_string_lossy()
                        .replace('\\', "/");

                    quote! {
                        |ctx, name| {
                            #core::module_loader::source::declare_builtin(
                                ctx,
                                name,
                                include_str!(concat!(env!("OUT_DIR"), "/builtins/", #javascript)),
                                include_str!(concat!(env!("OUT_DIR"), "/builtins/", #source_map)),
                            )
                        }
                    }
                }

                _ => {
                    return Err(syn::Error::new(
                        kind.span(),
                        "expected native(...), js(...) or ts(...)",
                    ));
                }
            };

            if !source.is_empty() {
                return Err(source.error("unexpected tokens"));
            }

            let explicit_alias = if modules.peek(Token![as]) {
                modules.parse::<Token![as]>()?;
                Some(modules.parse::<LitStr>()?)
            } else {
                None
            };

            let canonical = format!("{namespace}:{}", name.value());

            let module_alias = explicit_alias
                .or_else(|| (namespace == "node" && access_name == "Public").then(|| name.clone()));

            if !specifiers.insert(canonical.clone()) {
                return Err(syn::Error::new(
                    name.span(),
                    format!("duplicate module '{canonical}'"),
                ));
            }

            let alias = if let Some(alias) = module_alias {
                if !specifiers.insert(alias.value()) {
                    return Err(syn::Error::new(
                        alias.span(),
                        format!("duplicate alias '{}'", alias.value()),
                    ));
                }

                quote! { Some(#alias) }
            } else {
                quote! { None }
            };

            entries.push(quote! {
                #core::module_loader::registry::BuiltinModule::new(
                    #canonical,
                    #alias,
                    #core::module_loader::registry::Access::#access,
                    #loader,
                )
            });

            if !modules.is_empty() {
                modules.parse::<Token![,]>()?;
            }
        }
    }

    Ok(quote! {
        pub static BUILTIN_MODULES: &[#core::module_loader::registry::BuiltinModule] = &[
            #(#entries),*
        ];
    })
}

#[cfg(test)]
mod tests {
    use super::expand;
    use syn::parse::Parser;

    #[test]
    fn typescript_embeds_build_outputs_and_preserves_registry_metadata() {
        let output = expand
            .parse_str(
                r#"
            tuki { Private "core/ops" => native(CoreOps) }
            node {
                "fs" => ts("modules/fs.ts"),
                Strict "test" => ts("modules/test.ts"),
            }
        "#,
            )
            .unwrap()
            .to_string();

        assert!(output.contains("node:fs"));
        assert!(output.contains("Some (\"fs\")"));
        assert!(output.contains("Access :: Strict"));
        assert!(output.contains("Access :: Private"));
        assert!(output.contains("env ! (\"OUT_DIR\")"));
        assert!(output.contains("modules/fs.js"));
        assert!(output.contains("modules/fs.js.map"));
        assert!(!output.contains("include_str ! (\"modules/fs.ts\")"));
    }

    #[test]
    fn typescript_paths_must_stay_within_build_output() {
        for path in ["../outside.ts", "/absolute.ts", "module.js"] {
            let input = format!("node {{ \"test\" => ts({path:?}) }}");
            let error = expand.parse_str(&input).unwrap_err().to_string();

            assert!(error.contains("relative built-in .ts path"), "{error}");
        }
    }

    #[test]
    fn duplicate_identities_remain_rejected() {
        let error = expand
            .parse_str(
                r#"
            node {
                "fs" => ts("modules/fs.ts"),
                "fs" => js("fs.js"),
            }
        "#,
            )
            .unwrap_err()
            .to_string();

        assert!(error.contains("duplicate module 'node:fs'"), "{error}");
    }
}
