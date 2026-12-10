use std::{
    env,
    io::{self, IsTerminal},
};
use tuki_core::extension;
use tuki_core::rquickjs::{self, Ctx, Object};

fn initialize(ctx: &Ctx<'_>) -> rquickjs::Result<()> {
    let tuki_global = Object::new(ctx.clone())?;
    let no_color = match env::var("FORCE_COLOR").as_deref() {
        Ok("0") => true,
        Ok("") | Ok("1") | Ok("2") | Ok("3") | Ok("true") => false,
        _ => {
            env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty())
                || env::var_os("NODE_DISABLE_COLORS").is_some_and(|v| !v.is_empty())
                // Like Node, only color output that goes to a terminal by default.
                || !io::stdout().is_terminal()
        }
    };

    tuki_global.set("noColor", no_color)?;
    ctx.globals().set("Tuki", tuki_global)?;

    Ok(())
}

extension! {
    name = "node",
    state = initialize,
    dependencies = ["encoding"],
    grants = ["fs"],
    modules = {
        tuki { Private "node/buffer" => ts("buffer.ts") }
        node {
            "buffer" => ts("buffer_module.ts"),
            "module" => ts("module.ts"),
            "util" => ts("util.ts"),
        }
    },
}
