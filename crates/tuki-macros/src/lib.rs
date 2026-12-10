use proc_macro::TokenStream;
use quote::quote;
use syn::{ItemFn, Visibility, parse_macro_input};

#[proc_macro_attribute]
pub fn op(_attr: TokenStream, input: TokenStream) -> TokenStream {
    let mut func = parse_macro_input!(input as ItemFn);

    let name = func.sig.ident.clone();
    let vis = func.vis.clone();

    func.vis = Visibility::Inherited;

    quote! {
        #[allow(non_camel_case_types)]
        #vis struct #name;

        impl<'js> ::rquickjs::IntoJs<'js> for #name {
            fn into_js(
                self,
                ctx: &::rquickjs::Ctx<'js>,
            ) -> ::rquickjs::Result<::rquickjs::Value<'js>> {
                #func

                ::rquickjs::prelude::Func::new(#name)
                    .into_js(ctx)
            }
        }
    }
    .into()
}
