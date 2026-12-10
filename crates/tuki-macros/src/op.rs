use heck::ToLowerCamelCase;
use proc_macro2::TokenStream;
use quote::{format_ident, quote};
use syn::{FnArg, ItemFn, Visibility};

pub fn expand(mut func: ItemFn) -> syn::Result<TokenStream> {
    let name = func.sig.ident.clone();
    let vis = func.vis.clone();
    let export_name = name.to_string().to_lower_camel_case();

    func.vis = Visibility::Inherited;

    let wrapper = if func.sig.asyncness.is_some() {
        generate_async_wrapper(&func)?
    } else {
        quote! { #name }
    };

    let core = crate::extension::core_path();

    Ok(quote! {
        #[allow(non_camel_case_types)]
        #vis struct #name;

        impl #name {
            pub const NAME: &'static str = #export_name;
        }

        impl<'js> #core::rquickjs::IntoJs<'js> for #name {
            fn into_js(
                self,
                ctx: &#core::rquickjs::Ctx<'js>,
            ) -> #core::rquickjs::Result<#core::rquickjs::Value<'js>> {
                #func

                #core::rquickjs::prelude::Func::new(#wrapper)
                    .into_js(ctx)
            }
        }
    })
}

fn generate_async_wrapper(func: &ItemFn) -> syn::Result<TokenStream> {
    let name = &func.sig.ident;

    if !func.sig.generics.params.is_empty() {
        return Err(syn::Error::new_spanned(
            &func.sig.generics,
            "Async ops must use owned, non-generic arguments",
        ));
    }

    let mut params = Vec::new();
    let mut args = Vec::new();

    for (index, input) in func.sig.inputs.iter().enumerate() {
        let FnArg::Typed(arg) = input else {
            return Err(syn::Error::new_spanned(input, "Async ops cannot take self"));
        };

        let ident = format_ident!("__tuki_arg_{index}");
        let ty = &arg.ty;

        params.push(quote! {
            #ident: #ty
        });

        args.push(ident);
    }

    let core = crate::extension::core_path();

    Ok(quote! {
        |
            __ctx: #core::rquickjs::Ctx<'js>,
            #(#params),*
        | -> #core::rquickjs::Result<#core::rquickjs::Promise<'js>> {
            #core::ops::spawn(
                &__ctx,
                #name(#(#args),*),
            )
        }
    })
}
