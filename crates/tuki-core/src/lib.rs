use rquickjs::{Coerced, Context, Object, Runtime, context::EvalOptions};
use std::env;
use tuki_macros::op;

pub type Result<T> = rquickjs::Result<T>;

pub struct Tuki {
    runtime: Runtime,
    context: Context,
}

#[op]
fn print(value: Coerced<String>, error: bool) {
    if error {
        eprintln!("{}", value.0);
    } else {
        println!("{}", value.0);
    }
}

#[op]
fn read_file_sync(path: Coerced<String>) -> Result<String> {
    let content = std::fs::read_to_string(&path.0)?;
    Ok(content)
}

#[op]
fn write_file_sync(path: Coerced<String>, content: Coerced<String>) -> Result<()> {
    std::fs::write(&path.0, &content.0)?;
    Ok(())
}

impl Tuki {
    pub fn new() -> Result<Self> {
        let runtime = Runtime::new()?;
        let context = Context::full(&runtime)?;

        Ok(Self { runtime, context })
    }

    pub fn run_gc(&self) {
        self.runtime.run_gc();
    }

    pub fn execute_main(&self, code: &str) -> Result<()> {
        self.context.with(|ctx| {
            let mut options = EvalOptions::default();
            options.filename = Some("internal/bootstrap.js".into());

            let tuki_global = Object::new(ctx.clone())?;
            tuki_global.set("print", print)?;
            tuki_global.set("readFileSync", read_file_sync)?;
            tuki_global.set("writeFileSync", write_file_sync)?;

            let no_color = match env::var("FORCE_COLOR").as_deref() {
                Ok("0") => true,
                Ok("") | Ok("1") | Ok("2") | Ok("3") | Ok("true") => false,
                _ => {
                    env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty())
                        || env::var_os("NODE_DISABLE_COLORS").is_some_and(|v| !v.is_empty())
                }
            };

            tuki_global.set("noColor", no_color)?;

            ctx.globals().set("Tuki", tuki_global)?;
            ctx.eval_with_options::<rquickjs::Value<'_>, _>(
                include_str!("./js/bootstrap.js"),
                options,
            )?;
            ctx.eval::<rquickjs::Value<'_>, _>(code)?;

            Ok::<(), rquickjs::Error>(())
        })?;

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_works() {
        let tuki = Tuki::new().unwrap();
        tuki.execute_main("console.log('Hello, Tuki!');").unwrap();
    }
}
