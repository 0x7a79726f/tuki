use std::{
    io,
    net::{Ipv4Addr, Ipv6Addr},
    ptr,
};

use windows_sys::Win32::{
    Foundation::CloseHandle,
    NetworkManagement::IpHelper::{GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH},
    System::{
        Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ, RegGetValueW},
        SystemInformation::{
            ComputerNameDnsHostname, GetComputerNameExW, GetTickCount64, GlobalMemoryStatusEx,
            MEMORYSTATUSEX, OSVERSIONINFOW,
        },
        Threading::{
            GetPriorityClass, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            PROCESS_SET_INFORMATION, SetPriorityClass,
        },
        WindowsProgramming::GetUserNameW,
    },
    UI::Shell::SHGetFolderPathW,
};

use super::{Cpu, Interface, User};

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

fn from_wide(value: &[u16]) -> String {
    let end = value.iter().position(|&ch| ch == 0).unwrap_or(value.len());
    String::from_utf16_lossy(&value[..end])
}

fn registry_string(key: &str, name: &str) -> io::Result<String> {
    let mut buffer = [0u16; 1024];
    let mut bytes = std::mem::size_of_val(&buffer) as u32;
    // SAFETY: The UTF-16 names are NUL-terminated; the buffer is sized in bytes.
    let result = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_SZ,
            ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if result != 0 {
        return Err(io::Error::from_raw_os_error(result as i32));
    }
    Ok(from_wide(&buffer))
}

fn registry_dword(key: &str, name: &str) -> io::Result<u32> {
    let mut value = 0u32;
    let mut bytes = 4;
    // SAFETY: The output buffer is a DWORD and names are NUL-terminated.
    let result = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_DWORD,
            ptr::null_mut(),
            (&mut value as *mut u32).cast(),
            &mut bytes,
        )
    };
    if result != 0 {
        return Err(io::Error::from_raw_os_error(result as i32));
    }
    Ok(value)
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn RtlGetVersion(info: *mut OSVERSIONINFOW) -> i32;
    fn NtQuerySystemInformation(
        class: u32,
        buffer: *mut std::ffi::c_void,
        size: u32,
        written: *mut u32,
    ) -> i32;
}

pub(super) fn information() -> io::Result<Vec<String>> {
    // SAFETY: RtlGetVersion is given a correctly sized OSVERSIONINFOW.
    let mut info: OSVERSIONINFOW = unsafe { std::mem::zeroed() };
    info.dwOSVersionInfoSize = std::mem::size_of_val(&info) as u32;
    // SAFETY: info is initialized with its required size above.
    if unsafe { RtlGetVersion(&mut info) } < 0 {
        return Err(io::Error::other("RtlGetVersion failed"));
    }
    let release = format!(
        "{}.{}.{}",
        info.dwMajorVersion, info.dwMinorVersion, info.dwBuildNumber
    );
    let mut version = registry_string(
        r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
        "ProductName",
    )
    .unwrap_or_else(|_| "Windows".into());
    if info.dwMajorVersion == 10 && info.dwBuildNumber >= 22000 && version.starts_with("Windows 10")
    {
        version.replace_range(..10, "Windows 11");
    }
    let machine = std::env::consts::ARCH;
    Ok(vec!["Windows_NT".into(), version, release, machine.into()])
}

pub(super) fn hostname() -> io::Result<String> {
    let mut buffer = [0u16; 1024];
    let mut size = buffer.len() as u32;
    // SAFETY: The buffer is writable for size UTF-16 units.
    if unsafe { GetComputerNameExW(ComputerNameDnsHostname, buffer.as_mut_ptr(), &mut size) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(from_wide(&buffer))
}

pub(super) fn user() -> io::Result<User> {
    let mut name = [0u16; 1024];
    let mut size = name.len() as u32;
    let mut home = [0u16; 260];
    // SAFETY: Both functions receive writable UTF-16 buffers; CSIDL_PROFILE is 0x28.
    unsafe {
        if GetUserNameW(name.as_mut_ptr(), &mut size) == 0 {
            return Err(io::Error::last_os_error());
        }
        if SHGetFolderPathW(ptr::null_mut(), 0x28, ptr::null_mut(), 0, home.as_mut_ptr()) < 0 {
            return Err(io::Error::other("Cannot determine user profile directory"));
        }
    }
    Ok(User {
        uid: -1,
        gid: -1,
        username: from_wide(&name),
        homedir: from_wide(&home),
        shell: None,
    })
}

pub(super) fn memory(total: bool) -> u64 {
    // SAFETY: GlobalMemoryStatusEx receives a correctly sized MEMORYSTATUSEX.
    unsafe {
        let mut memory: MEMORYSTATUSEX = std::mem::zeroed();
        memory.dwLength = std::mem::size_of_val(&memory) as u32;
        if GlobalMemoryStatusEx(&mut memory) == 0 {
            return 0;
        }
        if total {
            memory.ullTotalPhys
        } else {
            memory.ullAvailPhys
        }
    }
}

pub(super) fn uptime() -> io::Result<f64> {
    // SAFETY: GetTickCount64 takes no arguments.
    Ok(unsafe { GetTickCount64() } as f64 / 1000.0)
}

pub(super) fn loadavg() -> [f64; 3] {
    [0.0; 3]
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct ProcessorTimes {
    idle: i64,
    kernel: i64,
    user: i64,
    dpc: i64,
    interrupt: i64,
    interrupt_count: u32,
}

pub(super) fn cpu_count() -> u32 {
    // SAFETY: ALL_PROCESSOR_GROUPS requests the system-wide logical CPU count.
    unsafe { windows_sys::Win32::System::Threading::GetActiveProcessorCount(0xffff) }
}

pub(super) fn cpus() -> io::Result<Vec<Cpu>> {
    let count = cpu_count() as usize;
    if count == 0 {
        return Ok(Vec::new());
    }
    let mut data = vec![ProcessorTimes::default(); count];
    let mut written = 0;
    // SAFETY: SystemProcessorPerformanceInformation (8) returns records matching
    // ProcessorTimes. Use the actual returned byte length, not the requested count.
    let status = unsafe {
        NtQuerySystemInformation(
            8,
            data.as_mut_ptr().cast(),
            (std::mem::size_of::<ProcessorTimes>() * count) as u32,
            &mut written,
        )
    };
    if status < 0 {
        return Err(io::Error::other("NtQuerySystemInformation failed"));
    }
    data.truncate(written as usize / std::mem::size_of::<ProcessorTimes>());
    Ok(data
        .iter()
        .enumerate()
        .map(|(index, cpu)| {
            let key = format!(r"HARDWARE\DESCRIPTION\System\CentralProcessor\{index}");
            let model =
                registry_string(&key, "ProcessorNameString").unwrap_or_else(|_| "unknown".into());
            let speed = registry_dword(&key, "~MHz").unwrap_or(0);
            let ms = |ticks: i64| ticks.max(0) as u64 / 10_000;
            Cpu {
                model,
                speed,
                times: [
                    ms(cpu.user),
                    0,
                    ms(cpu.kernel.saturating_sub(cpu.idle)),
                    ms(cpu.idle),
                    ms(cpu.interrupt),
                ],
            }
        })
        .collect())
}

pub(super) fn get_priority(pid: i32) -> io::Result<i32> {
    if pid < 0 {
        return Err(io::Error::from(io::ErrorKind::InvalidInput));
    }
    let pid = if pid == 0 {
        std::process::id()
    } else {
        pid as u32
    };
    // SAFETY: The checked process handle is closed on every successful open.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let class = GetPriorityClass(handle);
        let error = io::Error::last_os_error();
        CloseHandle(handle);
        match class {
            0x100 => Ok(-20),
            0x80 => Ok(-14),
            0x8000 => Ok(-7),
            0x20 => Ok(0),
            0x4000 => Ok(10),
            0x40 => Ok(19),
            _ => Err(error),
        }
    }
}

pub(super) fn set_priority(pid: i32, priority: i32) -> io::Result<()> {
    if pid < 0 {
        return Err(io::Error::from(io::ErrorKind::InvalidInput));
    }
    let pid = if pid == 0 {
        std::process::id()
    } else {
        pid as u32
    };
    let class = match priority {
        -20..=-15 => 0x100,
        -14..=-8 => 0x80,
        -7..=-1 => 0x8000,
        0..=9 => 0x20,
        10..=18 => 0x4000,
        19 => 0x40,
        _ => return Err(io::Error::from(io::ErrorKind::InvalidInput)),
    };
    // SAFETY: The OS validates priority and permissions; close the acquired handle.
    unsafe {
        let handle = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let status = SetPriorityClass(handle, class);
        let error = io::Error::last_os_error();
        CloseHandle(handle);
        if status == 0 {
            return Err(error);
        }
    }
    Ok(())
}

pub(super) fn interfaces() -> io::Result<Vec<Interface>> {
    // The adapter list contains pointers into this buffer. Use u64 storage for
    // alignment and keep it alive throughout traversal. Retry on buffer overflow.
    let mut size = 15 * 1024u32;
    let mut buffer;
    loop {
        buffer = vec![0u64; (size as usize).div_ceil(8)];
        // SAFETY: The buffer is aligned and large enough; the API updates size.
        let status = unsafe {
            GetAdaptersAddresses(0, 0x0e, ptr::null(), buffer.as_mut_ptr().cast(), &mut size)
        };
        if status == 111 && size <= 16 * 1024 * 1024 {
            continue;
        }
        if status == 232 {
            return Ok(Vec::new());
        }
        if status != 0 {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        break;
    }
    let mut result = Vec::new();
    // SAFETY: Windows initialized the linked lists and all referenced strings
    // and socket addresses. The buffer remains alive until traversal completes.
    unsafe {
        let mut current = buffer.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        while let Some(adapter) = current.as_ref() {
            current = adapter.Next;
            if adapter.OperStatus != 1 || adapter.FriendlyName.is_null() {
                continue;
            }
            let mut len = 0;
            while *adapter.FriendlyName.add(len) != 0 {
                len += 1;
            }
            let name = from_wide(std::slice::from_raw_parts(adapter.FriendlyName, len));
            let mut mac = [0; 6];
            if adapter.PhysicalAddressLength >= 6 {
                mac.copy_from_slice(&adapter.PhysicalAddress[..6]);
            }
            let mut unicast = adapter.FirstUnicastAddress;
            while let Some(entry) = unicast.as_ref() {
                unicast = entry.Next;
                let addr = entry.Address.lpSockaddr;
                if addr.is_null() || entry.Address.iSockaddrLength < 2 {
                    continue;
                }
                let bytes = std::slice::from_raw_parts(
                    addr.cast::<u8>(),
                    entry.Address.iSockaddrLength as usize,
                );
                let family = u16::from_ne_bytes([bytes[0], bytes[1]]);
                let prefix = entry.OnLinkPrefixLength;
                let (ip, mask, scope) = match family {
                    2 if bytes.len() >= 16 && prefix <= 32 => {
                        let ip = Ipv4Addr::new(bytes[4], bytes[5], bytes[6], bytes[7]);
                        let mask = if prefix == 0 {
                            0
                        } else {
                            u32::MAX << (32 - prefix)
                        };
                        (ip.into(), Ipv4Addr::from(mask).into(), 0)
                    }
                    23 if bytes.len() >= 28 && prefix <= 128 => {
                        let mut octets = [0; 16];
                        octets.copy_from_slice(&bytes[8..24]);
                        let mask = if prefix == 0 {
                            0
                        } else {
                            u128::MAX << (128 - prefix)
                        };
                        let scope =
                            u32::from_ne_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
                        (
                            Ipv6Addr::from(octets).into(),
                            Ipv6Addr::from(mask).into(),
                            scope,
                        )
                    }
                    _ => continue,
                };
                result.push(Interface {
                    name: name.clone(),
                    address: ip,
                    mask,
                    mac,
                    internal: adapter.IfType == 24,
                    scope,
                });
            }
        }
    }
    Ok(result)
}
