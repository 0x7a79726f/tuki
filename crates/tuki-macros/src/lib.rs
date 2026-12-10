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
mod op;

#[proc_macro]
pub fn builtin_modules(input: TokenStream) -> TokenStream {
    builtins::expand
        .parse(input)
        .unwrap_or_else(|err| err.into_compile_error())
        .into()
}

#[proc_macro_attribute]
pub fn op(_attr: TokenStream, input: TokenStream) -> TokenStream {
    let func = parse_macro_input!(input as ItemFn);

    op::expand(func)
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

    quote! {
        pub struct #name;

        impl ::rquickjs::module::ModuleDef for #name {
            fn declare<'js>(
                declarations: &::rquickjs::module::Declarations<'js>,
            ) -> ::rquickjs::Result<()> {
                #(
                    declarations.declare(#ops::NAME)?;
                )*

                Ok(())
            }

            fn evaluate<'js>(
                _ctx: &::rquickjs::Ctx<'js>,
                exports: &::rquickjs::module::Exports<'js>,
            ) -> ::rquickjs::Result<()> {
                #(
                    exports.export(#ops::NAME, #ops)?;
                )*

                Ok(())
            }
        }
    }
    .into()
}
