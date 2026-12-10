use proc_macro2::TokenStream;
use quote::{format_ident, quote};
use syn::{
    Ident, LitStr, Token, braced, bracketed,
    parse::{Parse, ParseStream},
};

pub fn core_path() -> TokenStream {
    match proc_macro_crate::crate_name("tuki-core") {
        Ok(proc_macro_crate::FoundCrate::Name(name)) => {
            let name = format_ident!("{name}");

            quote!(::#name)
        }
        _ => quote!(::tuki_core),
    }
}

pub fn expand(input: ParseStream<'_>) -> syn::Result<TokenStream> {
    let mut name = None;
    let mut dependencies = quote!(&[]);
    let mut grants = quote!(&[]);
    let mut bootstrap = quote!(&[]);
    let mut initialize = quote!(None);
    let mut ops = Vec::<Ident>::new();
    let mut modules = TokenStream::new();
    let mut keys = std::collections::HashSet::new();

    while !input.is_empty() {
        let key: Ident = input.parse()?;

        if !keys.insert(key.to_string()) {
            return Err(syn::Error::new(key.span(), "duplicate extension field"));
        }

        input.parse::<Token![=]>()?;

        match key.to_string().as_str() {
            "name" => name = Some(input.parse::<LitStr>()?),
            "dependencies" | "grants" | "bootstrap" => {
                let content;
                bracketed!(content in input);
                let values =
                    content.parse_terminated(|input| input.parse::<LitStr>(), Token![,])?;
                let values = quote!(&[#values]);

                match key.to_string().as_str() {
                    "dependencies" => dependencies = values,
                    "grants" => grants = values,
                    _ => bootstrap = values,
                }
            }
            "ops" => {
                let content;
                bracketed!(content in input);
                ops = content
                    .parse_terminated(Ident::parse, Token![,])?
                    .into_iter()
                    .collect();
            }
            "modules" => {
                let content;
                braced!(content in input);
                modules = content.parse()?;
            }
            "state" => {
                let function: syn::Path = input.parse()?;
                initialize = quote!(Some(#function));
            }
            _ => return Err(syn::Error::new(key.span(), "unknown extension field")),
        }

        if !input.is_empty() {
            input.parse::<Token![,]>()?;
        }
    }

    let name = name.ok_or_else(|| input.error("missing extension name"))?;
    let ops_path = format!("{}/ops", name.value());
    let core = core_path();

    let native = if ops.is_empty() {
        quote!()
    } else {
        quote!(tuki { Private #ops_path => native(__ExtensionOps) })
    };

    Ok(quote! {
        #core::generate_ops_module!(ops = [#(#ops),*], name = __ExtensionOps);
        #core::builtin_modules! { #native #modules }

        pub fn init() -> #core::extension::Extension {
            #core::extension::Extension {
                name: #name,
                dependencies: #dependencies,
                grants: #grants,
                modules: BUILTIN_MODULES,
                bootstrap: #bootstrap,
                initialize: #initialize,
            }
        }
    })
}
