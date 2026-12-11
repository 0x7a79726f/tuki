use heck::ToLowerCamelCase;
use proc_macro2::TokenStream;
use quote::{format_ident, quote};
use syn::{FnArg, ItemFn, Type, Visibility};

/// Parameters that do not count toward a function's `length`: the call context,
/// the receiver, optional parameters, and rest parameters.
fn counts_toward_length(ty: &Type) -> bool {
    let Type::Path(path) = ty else {
        return true;
    };

    path.path.segments.last().is_none_or(|segment| {
        !matches!(
            segment.ident.to_string().as_str(),
            "Ctx" | "This" | "Opt" | "Rest"
        )
    })
}

pub fn expand(mut func: ItemFn) -> syn::Result<TokenStream> {
    let name = func.sig.ident.clone();
    let vis = func.vis.clone();
    let export_name = name.to_string().to_lower_camel_case();
    let is_async = func.sig.asyncness.is_some();

    func.vis = Visibility::Inherited;

    if is_async && !func.sig.generics.params.is_empty() {
        return Err(syn::Error::new_spanned(
            &func.sig.generics,
            "Async ops must use owned, non-generic arguments",
        ));
    }

    let mut arguments = Vec::new();
    let mut length = 0i32;

    for (index, input) in func.sig.inputs.iter().enumerate() {
        let FnArg::Typed(argument) = input else {
            return Err(syn::Error::new_spanned(input, "Ops cannot take self"));
        };

        if counts_toward_length(&argument.ty) {
            length += 1;
        }

        arguments.push(format_ident!("__tuki_arg_{index}"));
    }

    let core = crate::extension::core_path();
    let call = if is_async {
        quote! {
            let __tuki_promise = #core::ops::spawn(__tuki_ctx, #name(#(#arguments),*))?;

            ::core::result::Result::Ok(__tuki_promise.as_value())
        }
    } else {
        quote! {
            #core::values::IntoJsResult::into_js_result(
                #name(#(#arguments),*),
                __tuki_ctx,
            )
        }
    };

    Ok(quote! {
        #[allow(non_camel_case_types)]
        #vis struct #name;

        impl #name {
            pub const NAME: &'static str = #export_name;
            pub const LENGTH: i32 = #length;

            /// Create the JavaScript function of this operation.
            pub fn create<'js>(
                ctx: #core::values::Ctx<'js>,
            ) -> #core::values::Result<#core::values::Function<'js>> {
                #func

                #core::values::Function::new(ctx, Self::NAME, Self::LENGTH, |__tuki_arguments| {
                    let __tuki_ctx = __tuki_arguments.ctx();

                    #(
                        let #arguments = #core::values::FromArg::from_arg(__tuki_arguments)?;
                    )*

                    #call
                })
            }
        }
    })
}
