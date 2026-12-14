//! System resolver operations. No DNS protocol queries are used by lookup().
// Some of these constants are not `i32` in windows-sys, so the casts are needed there.
#![allow(clippy::unnecessary_cast)]
use std::{
    ffi::CString,
    net::{IpAddr, SocketAddr},
    ptr,
};

#[cfg(unix)]
use libc as sys;
#[cfg(windows)]
use windows_sys::Win32::Networking::WinSock as sys;

pub const ADDRCONFIG: i32 = sys::AI_ADDRCONFIG as i32;
pub const V4MAPPED: i32 = sys::AI_V4MAPPED as i32;
pub const ALL: i32 = sys::AI_ALL as i32;

#[cfg(windows)]
fn initialize() {
    // std initializes Winsock once, including for applications embedding Tuki.
    let _ = std::net::UdpSocket::bind("127.0.0.1:0");
}
#[cfg(unix)]
fn initialize() {}

fn gai_error(code: i32) -> &'static str {
    #[cfg(unix)]
    {
        if code == sys::EAI_AGAIN {
            return "EAI_AGAIN";
        }
        if code == sys::EAI_FAIL {
            return "EAI_FAIL";
        }
        if code == sys::EAI_MEMORY {
            return "EAI_MEMORY";
        }
    }
    #[cfg(windows)]
    {
        if code == 11002 {
            return "EAI_AGAIN";
        }
        if code == 11003 {
            return "EAI_FAIL";
        }
        if code == 8 {
            return "EAI_MEMORY";
        }
    }
    "ENOTFOUND"
}

#[cfg(unix)]
type Info = sys::addrinfo;
#[cfg(windows)]
type Info = sys::ADDRINFOA;

pub fn lookup(host: String, family: u32, flags: i32) -> Result<Vec<(String, u32)>, &'static str> {
    initialize();
    let name = CString::new(host).map_err(|_| "ENOTFOUND")?;
    // SAFETY: addrinfo is a C struct initialized to zero; the system owns the result list.
    let mut hints: Info = unsafe { std::mem::zeroed() };
    hints.ai_family = match family {
        4 => sys::AF_INET as i32,
        6 => sys::AF_INET6 as i32,
        _ => sys::AF_UNSPEC as i32,
    };
    hints.ai_socktype = sys::SOCK_STREAM as i32;
    hints.ai_flags = flags;
    let mut result: *mut Info = ptr::null_mut();
    let status =
        unsafe { sys::getaddrinfo(name.as_ptr().cast(), ptr::null(), &hints, &mut result) };
    if status != 0 {
        return Err(gai_error(status));
    }
    struct Guard(*mut Info);
    impl Drop for Guard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { sys::freeaddrinfo(self.0) }
            }
        }
    }
    let _guard = Guard(result);
    let mut output = Vec::new();
    let mut current = result;
    while !current.is_null() {
        // SAFETY: all nodes and addresses belong to the live getaddrinfo list.
        let item = unsafe { &*current };
        let family = if item.ai_family == sys::AF_INET as i32 {
            4
        } else if item.ai_family == sys::AF_INET6 as i32 {
            6
        } else {
            0
        };
        if family != 0 && !item.ai_addr.is_null() {
            let mut host = [0u8; 1025];
            let status = unsafe {
                sys::getnameinfo(
                    item.ai_addr.cast(),
                    item.ai_addrlen as _,
                    host.as_mut_ptr().cast(),
                    host.len() as _,
                    ptr::null_mut(),
                    0,
                    sys::NI_NUMERICHOST as _,
                )
            };
            if status == 0 {
                let name = text(&host);
                let pair = (name, family);
                if !output.contains(&pair) {
                    output.push(pair);
                }
            }
        }
        current = item.ai_next;
    }
    if output.is_empty() {
        Err("ENOTFOUND")
    } else {
        Ok(output)
    }
}

fn text(value: &[u8]) -> String {
    let end = value.iter().position(|b| *b == 0).unwrap_or(value.len());
    String::from_utf8_lossy(&value[..end]).into_owned()
}

pub fn lookup_service(ip: IpAddr, port: u16) -> Result<(String, String), &'static str> {
    initialize();
    let address = socket2::SockAddr::from(SocketAddr::new(ip, port));
    let mut host = [0u8; 1025];
    let mut service = [0u8; 64];
    // SAFETY: SockAddr and both writable buffers remain valid throughout the call.
    let status = unsafe {
        sys::getnameinfo(
            address.as_ptr().cast(),
            address.len() as _,
            host.as_mut_ptr().cast(),
            host.len() as _,
            service.as_mut_ptr().cast(),
            service.len() as _,
            sys::NI_NAMEREQD as _,
        )
    };
    if status == 0 {
        Ok((text(&host), text(&service)))
    } else {
        Err(gai_error(status))
    }
}

#[cfg(unix)]
pub fn servers() -> Vec<String> {
    std::fs::read_to_string("/etc/resolv.conf")
        .unwrap_or_default()
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            if fields.next()? != "nameserver" {
                return None;
            }
            let value = fields.next()?;
            super::wire::server(value).map(super::wire::format_server)
        })
        .collect()
}

#[cfg(windows)]
pub fn servers() -> Vec<String> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH,
    };
    initialize();
    let mut size = 15000u32;
    // Allocate an aligned backing buffer for the adapter and DNS linked lists.
    for _ in 0..3 {
        let mut data = vec![0u64; (size as usize).div_ceil(8)];
        let head = data.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let status = unsafe { GetAdaptersAddresses(0, 0x23, ptr::null(), head, &mut size) };
        if status == 111 {
            continue;
        }
        if status != 0 {
            return Vec::new();
        }
        let mut output = Vec::new();
        let mut adapter = head;
        while !adapter.is_null() {
            let info = unsafe { &*adapter };
            if info.OperStatus == 1 {
                let mut dns = info.FirstDnsServerAddress;
                while !dns.is_null() {
                    let item = unsafe { &*dns };
                    let mut host = [0u8; 1025];
                    let addr = item.Address;
                    if !addr.lpSockaddr.is_null()
                        && unsafe {
                            sys::getnameinfo(
                                addr.lpSockaddr,
                                addr.iSockaddrLength,
                                host.as_mut_ptr(),
                                host.len() as u32,
                                ptr::null_mut(),
                                0,
                                sys::NI_NUMERICHOST as _,
                            )
                        } == 0
                    {
                        let value = text(&host);
                        if !output.contains(&value) {
                            output.push(value);
                        }
                    }
                    dns = item.Next;
                }
            }
            adapter = info.Next;
        }
        return output;
    }
    Vec::new()
}
