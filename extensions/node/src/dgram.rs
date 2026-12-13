//! Node UDP compatibility adapter. Datagram I/O lives in the standalone udp extension.
use std::io;
use tuki_core::{
    extension, op,
    values::{Ctx, Object, Result},
};

#[op]
fn dgram_error<'js>(ctx: Ctx<'js>, raw: i32, kind: String, syscall: String) -> Result<Object<'js>> {
    let error = if raw != 0 {
        io::Error::from_raw_os_error(raw)
    } else {
        use io::ErrorKind::*;
        io::Error::from(match kind.as_str() {
            "ConnectionRefused" => ConnectionRefused,
            "ConnectionReset" => ConnectionReset,
            "AddrInUse" => AddrInUse,
            "AddrNotAvailable" => AddrNotAvailable,
            "PermissionDenied" => PermissionDenied,
            "InvalidInput" => InvalidInput,
            "Unsupported" => Unsupported,
            "NotFound" => NotFound,
            _ => Other,
        })
    };
    crate::uv::context(ctx, &error, &syscall, None, None)
}

extension! {
    name = "node-dgram",
    dependencies = ["node", "udp"],
    ops = [dgram_error],
    modules = {
        node {
            "dgram" => ts("dgram/mod.ts"),
        }
    },
}
