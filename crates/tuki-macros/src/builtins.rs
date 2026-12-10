use std::collections::HashSet;

use proc_macro2::TokenStream;
use quote::quote;
use syn::{Ident, LitStr, Token, Type, braced, parenthesized, parse::ParseStream};

pub fn expand(input: ParseStream<'_>) -> syn::Result<TokenStream> {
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
                            Module::declare_def::<#module, _>(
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
                            Module::declare(
                                ctx.clone(),
                                name,
                                include_str!(#path),
                            )
                        }
                    }
                }

                _ => {
                    return Err(syn::Error::new(
                        kind.span(),
                        "expected native(...) or js(...)",
                    ));
                }
            };

            if !source.is_empty() {
                return Err(source.error("unexpected tokens"));
            }

            let canonical = format!("{namespace}:{}", name.value());

            let has_alias = namespace == "node" && access_name == "Public";

            if !specifiers.insert(canonical.clone()) {
                return Err(syn::Error::new(
                    name.span(),
                    format!("duplicate module '{canonical}'"),
                ));
            }

            if has_alias && !specifiers.insert(name.value()) {
                return Err(syn::Error::new(
                    name.span(),
                    format!("duplicate alias '{}'", name.value()),
                ));
            }

            let alias = if has_alias {
                quote! { Some(#name) }
            } else {
                quote! { None }
            };

            entries.push(quote! {
                BuiltinModule::new(
                    #canonical,
                    #alias,
                    Access::#access,
                    #loader,
                )
            });

            if !modules.is_empty() {
                modules.parse::<Token![,]>()?;
            }
        }
    }

    Ok(quote! {
        pub static BUILTIN_MODULES: &[BuiltinModule] = &[
            #(#entries),*
        ];
    })
}
