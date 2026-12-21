//! Node API adapter. TCP ownership and I/O remain in the standalone tcp extension.
use std::{
    io,
    net::{Ipv4Addr, Ipv6Addr},
};
use tuki_core::{
    extension, op,
    values::{Ctx, Object, Result},
};

#[op]
fn net_ip(value: String) -> u32 {
    if value.parse::<Ipv4Addr>().is_ok() {
        return 4;
    }
    let address = match value.split_once('%') {
        Some((address, zone))
            if !zone.is_empty()
                && zone.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':')
                }) =>
        {
            address
        }
        Some(_) => return 0,
        None => &value,
    };
    if address.parse::<Ipv6Addr>().is_ok() {
        6
    } else {
        0
    }
}

#[op]
fn net_error<'js>(ctx: Ctx<'js>, raw: i32, kind: String, syscall: String) -> Result<Object<'js>> {
    let error = if raw != 0 {
        io::Error::from_raw_os_error(raw)
    } else {
        use io::ErrorKind::*;
        io::Error::from(match kind.as_str() {
            "ConnectionRefused" => ConnectionRefused,
            "ConnectionReset" => ConnectionReset,
            "ConnectionAborted" => ConnectionAborted,
            "AddrInUse" => AddrInUse,
            "AddrNotAvailable" => AddrNotAvailable,
            "BrokenPipe" => BrokenPipe,
            "TimedOut" => TimedOut,
            "InvalidInput" => InvalidInput,
            "PermissionDenied" => PermissionDenied,
            "Unsupported" => Unsupported,
            "NotFound" => NotFound,
            _ => Other,
        })
    };
    crate::uv::context(ctx, &error, &syscall, None, None)
}

extension! {
    name = "node-net",
    dependencies = ["node", "node-stream", "tcp", "timers"],
    grants = ["node-tls"],
    ops = [net_ip, net_error],
    modules = {
        tuki {
            Private "node-net/common" => ts("net/common.ts"),
            Private "node-net/socket" => ts("net/socket.ts"),
            Private "node-net/server" => ts("net/server.ts"),
        }
        node {
            "net" => ts("net/mod.ts"),
        }
    },
}
