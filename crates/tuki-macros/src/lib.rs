use proc_macro::TokenStream;
use quote::quote;
use syn::parse::Parser;
use syn::{
    Ident, ItemFn, Token, bracketed,
    parse::{Parse, ParseStream},
    parse_macro_input,
    punctuated::Punctuated,
};

mod builtins;
mod extension;
mod op;

#[proc_macro]
pub fn extension(input: TokenStream) -> TokenStream {
    extension::expand
        .parse(input)
        .unwrap_or_else(|error| error.into_compile_error())
        .into()
}

#[proc_macro]
pub fn builtin_modules(input: TokenStream) -> TokenStream {
    builtins::expand
        .parse(input)
        .unwrap_or_else(|err| err.into_compile_error())
        .into()
}

#[proc_macro_attribute]
pub fn op(attr: TokenStream, input: TokenStream) -> TokenStream {
    let func = parse_macro_input!(input as ItemFn);

    op::expand(func, attr.into())
        .unwrap_or_else(|err| err.into_compile_error())
        .into()
}

struct ModuleInput {
    ops: Punctuated<Ident, Token![,]>,
    name: Ident,
}

impl Parse for ModuleInput {
    fn parse(input: ParseStream) -> syn::Result<Self> {
        let key: Ident = input.parse()?;

        if key != "ops" {
            return Err(syn::Error::new(key.span(), "expected ops"));
        }

        input.parse::<Token![=]>()?;

        let content;
        bracketed!(content in input);

        let ops = content.parse_terminated(Ident::parse, Token![,])?;

        input.parse::<Token![,]>()?;

        let key: Ident = input.parse()?;

        if key != "name" {
            return Err(syn::Error::new(key.span(), "expected name"));
        }

        input.parse::<Token![=]>()?;

        let name = input.parse()?;

        if input.peek(Token![,]) {
            input.parse::<Token![,]>()?;
        }

        Ok(Self { ops, name })
    }
}

#[proc_macro]
pub fn generate_ops_module(input: TokenStream) -> TokenStream {
    let ModuleInput { ops, name } = parse_macro_input!(input as ModuleInput);

    let ops: Vec<_> = ops.into_iter().collect();

    let core = extension::core_path();

    quote! {
        pub struct #name;

        impl #core::module_loader::synthetic::NativeModule for #name {
            fn export_names() -> &'static [&'static str] {
                &[#(#ops::NAME),*]
            }

            fn export<'js>(
                ctx: #core::values::Ctx<'js>,
                name: &str,
            ) -> #core::values::Result<#core::values::Value<'js>> {
                #(
                    if name == #ops::NAME {
                        return ::core::result::Result::Ok(#ops::create(ctx)?.as_value());
                    }
                )*

                ::core::result::Result::Err(#core::values::Error::message(
                    ::std::format!("Unknown native operation {name}"),
                ))
            }
        }
    }
    .into()
}
