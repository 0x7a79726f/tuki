use std::{
    collections::HashMap,
    ffi::{CStr, c_char},
    io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    ptr,
};

use super::{Cpu, Interface, User};

fn text(value: *const c_char) -> String {
    if value.is_null() {
        return String::new();
    }
    // SAFETY: All callers pass NUL-terminated strings supplied by libc.
    unsafe { CStr::from_ptr(value) }
        .to_string_lossy()
        .into_owned()
}

pub(super) fn information() -> io::Result<Vec<String>> {
    // SAFETY: uname initializes the structure on success.
    unsafe {
        let mut info: libc::utsname = std::mem::zeroed();
        if libc::uname(&mut info) != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(vec![
            text(info.sysname.as_ptr()),
            text(info.version.as_ptr()),
            text(info.release.as_ptr()),
            text(info.machine.as_ptr()),
        ])
    }
}

pub(super) fn hostname() -> io::Result<String> {
    let mut buffer = [0 as c_char; 1024];
    // SAFETY: The writable buffer is valid for the supplied length.
    if unsafe { libc::gethostname(buffer.as_mut_ptr(), buffer.len()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    buffer[1023] = 0;
    Ok(text(buffer.as_ptr()))
}

pub(super) fn user() -> io::Result<User> {
    // SAFETY: getpwuid_r writes pointers into the caller-owned buffer. Copy
    // those strings before dropping it; retry when it reports insufficient space.
    unsafe {
        let uid = libc::geteuid();
        let mut size = 4096;
        loop {
            let mut buffer = vec![0 as c_char; size];
            let mut entry: libc::passwd = std::mem::zeroed();
            let mut result = ptr::null_mut();
            let status = libc::getpwuid_r(uid, &mut entry, buffer.as_mut_ptr(), size, &mut result);
            if status == libc::ERANGE && size < 1024 * 1024 {
                size *= 2;
                continue;
            }
            if status != 0 {
                return Err(io::Error::from_raw_os_error(status));
            }
            if result.is_null() {
                return Err(io::Error::from(io::ErrorKind::NotFound));
            }
            return Ok(User {
                uid: i64::from(entry.pw_uid),
                gid: i64::from(entry.pw_gid),
                username: text(entry.pw_name),
                homedir: text(entry.pw_dir),
                shell: Some(text(entry.pw_shell)),
            });
        }
    }
}

pub(super) fn loadavg() -> [f64; 3] {
    let mut values = [0.0; 3];
    // SAFETY: getloadavg writes at most three doubles.
    unsafe { libc::getloadavg(values.as_mut_ptr(), 3) };
    values
}

#[cfg(target_os = "linux")]
unsafe fn errno() -> *mut libc::c_int {
    unsafe { libc::__errno_location() }
}

#[cfg(target_os = "macos")]
unsafe fn errno() -> *mut libc::c_int {
    unsafe { libc::__error() }
}

pub(super) fn get_priority(pid: i32) -> io::Result<i32> {
    // SAFETY: errno is thread-local. -1 is a valid nice value, so check errno.
    unsafe {
        *errno() = 0;
        let priority = libc::getpriority(libc::PRIO_PROCESS, pid as _);
        if priority == -1 && *errno() != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(priority)
    }
}

pub(super) fn set_priority(pid: i32, priority: i32) -> io::Result<()> {
    // SAFETY: Scalar arguments; the OS checks permissions and PID validity.
    if unsafe { libc::setpriority(libc::PRIO_PROCESS, pid as _, priority) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub(super) fn memory(total: bool) -> u64 {
    let key = if total { "MemTotal:" } else { "MemAvailable:" };
    if let Ok(contents) = std::fs::read_to_string("/proc/meminfo")
        && let Some(value) = contents.lines().find_map(|line| {
            line.strip_prefix(key)?
                .split_whitespace()
                .next()?
                .parse::<u64>()
                .ok()
        })
    {
        return value * 1024;
    }
    // SAFETY: sysinfo initializes the structure on success.
    unsafe {
        let mut info: libc::sysinfo = std::mem::zeroed();
        if libc::sysinfo(&mut info) != 0 {
            return 0;
        }
        let pages = if total { info.totalram } else { info.freeram };
        pages * u64::from(info.mem_unit)
    }
}

#[cfg(target_os = "linux")]
pub(super) fn uptime() -> io::Result<f64> {
    if let Ok(contents) = std::fs::read_to_string("/proc/uptime")
        && let Some(value) = contents
            .split_whitespace()
            .next()
            .and_then(|v| v.parse().ok())
    {
        return Ok(value);
    }
    // SAFETY: clock_gettime writes a complete timespec on success.
    unsafe {
        let mut time: libc::timespec = std::mem::zeroed();
        if libc::clock_gettime(libc::CLOCK_BOOTTIME, &mut time) != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(time.tv_sec as f64)
    }
}

#[cfg(target_os = "linux")]
pub(super) fn cpus() -> io::Result<Vec<Cpu>> {
    let cpuinfo = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let mut models = HashMap::new();
    let mut speeds = HashMap::new();
    for block in cpuinfo.split("\n\n") {
        let mut id = None;
        let mut model = None;
        let mut speed = None;
        for line in block.lines() {
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let value = value.trim();
            match key.trim() {
                "processor" => id = value.parse::<u32>().ok(),
                "model name" | "Processor" | "cpu model" | "Hardware" => model = Some(value),
                "CPU part" if model.is_none() => model = Some(value),
                "cpu MHz" => speed = value.parse::<f64>().ok().map(|v| v as u32),
                _ => {}
            }
        }
        if let Some(id) = id {
            if let Some(model) = model {
                models.insert(id, model);
            }
            if let Some(speed) = speed {
                speeds.insert(id, speed);
            }
        }
    }
    // SAFETY: sysconf takes only a constant selector.
    let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    if ticks <= 0 {
        return Err(io::Error::last_os_error());
    }
    let stat = std::fs::read_to_string("/proc/stat")?;
    let mut result = Vec::new();
    for line in stat.lines() {
        let mut fields = line.split_whitespace();
        let Some(id) = fields
            .next()
            .and_then(|s| s.strip_prefix("cpu"))
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        let mut times = [0_u64; 6];
        for time in &mut times {
            *time = fields.next().and_then(|v| v.parse().ok()).unwrap_or(0) * 1000 / ticks as u64;
        }
        let speed = std::fs::read_to_string(format!(
            "/sys/devices/system/cpu/cpu{id}/cpufreq/scaling_cur_freq"
        ))
        .ok()
        .and_then(|v| v.trim().parse::<u32>().ok())
        .map(|v| v / 1000)
        .unwrap_or_else(|| speeds.get(&id).copied().unwrap_or(0));
        result.push(Cpu {
            model: models.get(&id).copied().unwrap_or("unknown").to_owned(),
            speed,
            times: [times[0], times[1], times[2], times[3], times[5]],
        });
    }
    Ok(result)
}

#[cfg(target_os = "macos")]
// libc's Mach bindings are deprecated but available at our pinned version.
// Keep this narrowly scoped until we migrate to a dedicated Mach binding crate.
#[allow(deprecated)]
mod darwin {
    use super::*;
    use std::{ffi::c_void, sync::OnceLock};

    unsafe extern "C" {
        fn mach_port_deallocate(
            task: libc::mach_port_t,
            name: libc::mach_port_t,
        ) -> libc::kern_return_t;
    }

    fn sysctl(name: &CStr, output: &mut [u8]) -> io::Result<usize> {
        let mut size = output.len();
        // SAFETY: sysctlbyname receives a NUL-terminated selector and writable buffer.
        let status = unsafe {
            libc::sysctlbyname(
                name.as_ptr(),
                output.as_mut_ptr().cast::<c_void>(),
                &mut size,
                ptr::null_mut(),
                0,
            )
        };
        if status != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(size.min(output.len()))
    }

    fn number(name: &CStr) -> u64 {
        let mut bytes = [0; 8];
        match sysctl(name, &mut bytes) {
            Ok(8) => u64::from_ne_bytes(bytes),
            Ok(4) => u64::from(u32::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])),
            _ => 0,
        }
    }

    pub(crate) fn memory(total: bool) -> u64 {
        if total {
            return number(c"hw.memsize");
        }
        // SAFETY: host_statistics initializes a vm_statistics record, with the
        // count expressed in integer_t units.
        unsafe {
            let mut stats: libc::vm_statistics_data_t = std::mem::zeroed();
            let mut count =
                (std::mem::size_of_val(&stats) / std::mem::size_of::<libc::integer_t>()) as u32;
            let host = libc::mach_host_self();
            let status = libc::host_statistics(
                host,
                libc::HOST_VM_INFO,
                (&mut stats as *mut libc::vm_statistics_data_t).cast(),
                &mut count,
            );
            mach_port_deallocate(libc::mach_task_self(), host);
            if status != 0 {
                return 0;
            }
            u64::from(stats.free_count) * libc::sysconf(libc::_SC_PAGESIZE).max(0) as u64
        }
    }

    pub(crate) fn uptime() -> io::Result<f64> {
        // SAFETY: KERN_BOOTTIME fills a timeval with the system boot timestamp.
        unsafe {
            let mut boot: libc::timeval = std::mem::zeroed();
            let mut selectors = [libc::CTL_KERN, libc::KERN_BOOTTIME];
            let mut size = std::mem::size_of_val(&boot);
            if libc::sysctl(
                selectors.as_mut_ptr(),
                selectors.len() as u32,
                (&mut boot as *mut libc::timeval).cast(),
                &mut size,
                ptr::null_mut(),
                0,
            ) != 0
            {
                return Err(io::Error::last_os_error());
            }
            let now = libc::time(ptr::null_mut());
            Ok((now - boot.tv_sec).max(0) as f64)
        }
    }

    /// The processor model and nominal speed in MHz. Both are fixed for the life of the
    /// process, so they are read once instead of costing two sysctl calls per snapshot.
    fn model_and_speed() -> io::Result<&'static (String, u32)> {
        static MODEL: OnceLock<(String, u32)> = OnceLock::new();

        if let Some(model) = MODEL.get() {
            return Ok(model);
        }

        let mut model = [0; 512];
        let len = sysctl(c"machdep.cpu.brand_string", &mut model)
            .or_else(|_| sysctl(c"hw.model", &mut model))?;
        let model = String::from_utf8_lossy(&model[..len])
            .trim_end_matches('\0')
            .to_owned();
        let frequency = number(c"hw.cpufrequency");
        // libuv uses 2400 MHz as an estimate when Apple Silicon does not expose it.
        let speed = if frequency == 0 {
            2400
        } else {
            (frequency / 1_000_000) as u32
        };

        Ok(MODEL.get_or_init(|| (model, speed)))
    }

    pub(crate) fn cpus() -> io::Result<Vec<Cpu>> {
        let (model, speed) = model_and_speed()?;
        let speed = *speed;
        // SAFETY: host_processor_info returns kernel-allocated integer arrays.
        // Read only the returned count and deallocate the exact byte size.
        unsafe {
            let host = libc::mach_host_self();
            let mut count = 0;
            let mut values: *mut libc::integer_t = ptr::null_mut();
            let mut words = 0;
            let status = libc::host_processor_info(
                host,
                libc::PROCESSOR_CPU_LOAD_INFO,
                &mut count,
                &mut values,
                &mut words,
            );
            mach_port_deallocate(libc::mach_task_self(), host);
            if status != 0 || values.is_null() {
                return Err(io::Error::other("host_processor_info failed"));
            }
            let data = std::slice::from_raw_parts(values, words as usize);
            let ticks = libc::sysconf(libc::_SC_CLK_TCK).max(1) as u64;
            let (records, _) = data.as_chunks::<4>();
            let result = records
                .iter()
                .take(count as usize)
                .map(|cpu| {
                    let ms = |index: usize| u64::from(cpu[index] as u32) * 1000 / ticks;
                    Cpu {
                        model: model.clone(),
                        speed,
                        times: [ms(0), ms(3), ms(1), ms(2), 0],
                    }
                })
                .collect();
            libc::vm_deallocate(
                libc::mach_task_self(),
                values as libc::vm_address_t,
                words as usize * std::mem::size_of::<libc::integer_t>(),
            );
            Ok(result)
        }
    }
}

#[cfg(target_os = "macos")]
pub(super) use darwin::{cpus, memory, uptime};

fn address(addr: *const libc::sockaddr) -> Option<(IpAddr, u32)> {
    if addr.is_null() {
        return None;
    }
    // SAFETY: getifaddrs provides a sockaddr matching the family tag.
    unsafe {
        match (*addr).sa_family as i32 {
            libc::AF_INET => {
                let addr = &*addr.cast::<libc::sockaddr_in>();
                Some((Ipv4Addr::from(addr.sin_addr.s_addr.to_ne_bytes()).into(), 0))
            }
            libc::AF_INET6 => {
                let addr = &*addr.cast::<libc::sockaddr_in6>();
                Some((
                    Ipv6Addr::from(addr.sin6_addr.s6_addr).into(),
                    addr.sin6_scope_id,
                ))
            }
            _ => None,
        }
    }
}

pub(super) fn interfaces() -> io::Result<Vec<Interface>> {
    struct Addresses(*mut libc::ifaddrs);
    impl Drop for Addresses {
        fn drop(&mut self) {
            // SAFETY: This list came from a successful getifaddrs call.
            unsafe { libc::freeifaddrs(self.0) }
        }
    }
    let mut head = ptr::null_mut();
    // SAFETY: getifaddrs initializes a linked list on success.
    if unsafe { libc::getifaddrs(&mut head) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let list = Addresses(head);
    let mut macs = HashMap::new();
    let mut result = Vec::new();
    // SAFETY: All records and address pointers remain valid until list is dropped.
    unsafe {
        let mut current = list.0;
        while let Some(entry) = current.as_ref() {
            current = entry.ifa_next;
            if entry.ifa_addr.is_null() {
                continue;
            }
            let name = text(entry.ifa_name);
            let family = (*entry.ifa_addr).sa_family as i32;
            #[cfg(target_os = "linux")]
            if family == libc::AF_PACKET {
                let link = &*entry.ifa_addr.cast::<libc::sockaddr_ll>();
                if link.sll_halen >= 6 {
                    let mut mac = [0; 6];
                    mac.copy_from_slice(&link.sll_addr[..6]);
                    macs.insert(name.clone(), mac);
                }
            }
            #[cfg(target_os = "macos")]
            if family == libc::AF_LINK {
                let link = &*entry.ifa_addr.cast::<libc::sockaddr_dl>();
                let offset = link.sdl_nlen as usize;
                if link.sdl_alen >= 6 && 8 + offset + 6 <= link.sdl_len as usize {
                    let mut mac = [0; 6];
                    ptr::copy_nonoverlapping(
                        entry.ifa_addr.cast::<u8>().add(8 + offset),
                        mac.as_mut_ptr(),
                        6,
                    );
                    macs.insert(name.clone(), mac);
                }
            }
            if entry.ifa_flags & libc::IFF_UP as u32 == 0
                || entry.ifa_flags & libc::IFF_RUNNING as u32 == 0
            {
                continue;
            }
            let Some((ip, scope)) = address(entry.ifa_addr) else {
                continue;
            };
            let Some((mask, _)) = address(entry.ifa_netmask) else {
                continue;
            };
            result.push(Interface {
                name,
                address: ip,
                mask,
                mac: [0; 6],
                internal: entry.ifa_flags & libc::IFF_LOOPBACK as u32 != 0,
                scope,
            });
        }
    }
    for entry in &mut result {
        if let Some(mac) = macs.get(&entry.name) {
            entry.mac = *mac;
        }
    }
    Ok(result)
}
