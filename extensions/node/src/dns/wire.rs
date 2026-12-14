//! DNS wire queries over UDP with TCP fallback. The decoder treats all packet
//! contents as untrusted and bounds compression traversal and RDATA reads.
use serde_json::{Value, json};
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpSocket, TcpStream, UdpSocket},
    time::timeout,
};

type Answer<T> = Result<T, &'static str>;
const BAD: &str = "EBADRESP";
const TYPES: &[(&str, u16)] = &[
    ("A", 1),
    ("AAAA", 28),
    ("ANY", 255),
    ("CAA", 257),
    ("CNAME", 5),
    ("MX", 15),
    ("NAPTR", 35),
    ("NS", 2),
    ("PTR", 12),
    ("SOA", 6),
    ("SRV", 33),
    ("TLSA", 52),
    ("TXT", 16),
];
pub fn rrtype(name: &str) -> Option<u16> {
    TYPES.iter().find(|(s, _)| *s == name).map(|(_, n)| *n)
}

pub fn server(value: &str) -> Option<SocketAddr> {
    if let Ok(ip) = value.parse::<IpAddr>() {
        return Some(SocketAddr::new(ip, 53));
    }
    if let Ok(addr) = value.parse::<SocketAddr>() {
        return (addr.port() != 0).then_some(addr);
    }
    if let Some(ip) = value.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        return format!("[{ip}]:53").parse().ok();
    }
    if value.contains(':') {
        return format!("[{value}]:53").parse().ok();
    }
    None
}
pub fn format_server(addr: SocketAddr) -> String {
    if addr.port() != 53 {
        return addr.to_string();
    }
    match addr {
        SocketAddr::V6(v6) if v6.scope_id() != 0 => format!("{}%{}", v6.ip(), v6.scope_id()),
        _ => addr.ip().to_string(),
    }
}
pub fn reverse_name(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, d] = ip.octets();
            format!("{d}.{c}.{b}.{a}.in-addr.arpa")
        }
        IpAddr::V6(ip) => {
            let mut result = String::new();
            for b in ip.octets().iter().rev() {
                result.push_str(&format!("{:x}.{:x}.", b & 15, b >> 4));
            }
            result.push_str("ip6.arpa");
            result
        }
    }
}

fn read_u16(packet: &[u8], offset: usize) -> Answer<u16> {
    Ok(u16::from_be_bytes(
        packet
            .get(offset..offset + 2)
            .ok_or(BAD)?
            .try_into()
            .map_err(|_| BAD)?,
    ))
}
fn read_u32(packet: &[u8], offset: usize) -> Answer<u32> {
    Ok(u32::from_be_bytes(
        packet
            .get(offset..offset + 4)
            .ok_or(BAD)?
            .try_into()
            .map_err(|_| BAD)?,
    ))
}

fn name(packet: &[u8], cursor: &mut usize, end: usize) -> Answer<String> {
    let mut pos = *cursor;
    let mut jumped = false;
    let mut labels = Vec::new();
    let mut length = 1;
    for _ in 0..256 {
        let bound = if jumped { packet.len() } else { end };
        if pos >= bound {
            return Err(BAD);
        }
        let n = packet[pos];
        if n == 0 {
            if !jumped {
                *cursor = pos + 1;
            }
            return Ok(labels.join("."));
        }
        if n & 0xc0 == 0xc0 {
            if pos + 1 >= bound {
                return Err(BAD);
            }
            let target = (((n & 0x3f) as usize) << 8) | packet[pos + 1] as usize;
            // RFC 1035 compression points to earlier names. Backward-only
            // pointers also eliminate pointer loops.
            if target >= pos {
                return Err(BAD);
            }
            if !jumped {
                *cursor = pos + 2;
                jumped = true;
            }
            pos = target;
            continue;
        }
        if n > 63 {
            return Err(BAD);
        }
        pos += 1;
        let next = pos + n as usize;
        length += n as usize + 1;
        if next > bound || length > 255 {
            return Err(BAD);
        }
        labels.push(String::from_utf8_lossy(&packet[pos..next]).into_owned());
        pos = next;
    }
    Err(BAD)
}
fn char_string(packet: &[u8], cursor: &mut usize, end: usize) -> Answer<String> {
    if *cursor >= end {
        return Err(BAD);
    }
    let len = packet[*cursor] as usize;
    *cursor += 1;
    if *cursor + len > end {
        return Err(BAD);
    }
    let s = packet[*cursor..*cursor + len]
        .iter()
        .map(|b| char::from(*b))
        .collect();
    *cursor += len;
    Ok(s)
}

fn encode(host: &str, kind: u16, id: u16) -> Answer<Vec<u8>> {
    let mut packet = vec![0; 12];
    packet[..2].copy_from_slice(&id.to_be_bytes());
    packet[2] = 1; // recursion desired
    packet[5] = 1;
    let ascii;
    let host = if host.is_ascii() {
        host
    } else {
        ascii = idna::domain_to_ascii(host).map_err(|_| "EBADNAME")?;
        &ascii
    };
    let host = host.strip_suffix('.').unwrap_or(host);
    if !host.is_empty() {
        for label in host.split('.') {
            if label.is_empty()
                || label.len() > 63
                || !label.is_ascii()
                || label.bytes().any(|b| b.is_ascii_control() || b == b' ')
            {
                return Err("EBADNAME");
            }
            packet.push(label.len() as u8);
            packet.extend_from_slice(label.as_bytes());
        }
    }
    packet.push(0);
    if packet.len() - 12 > 255 {
        return Err("EBADNAME");
    }
    packet.extend_from_slice(&kind.to_be_bytes());
    packet.extend_from_slice(&[0, 1]);
    Ok(packet)
}
fn header(packet: &[u8], query: &[u8]) -> Answer<u16> {
    if packet.len() < 12 || packet[..2] != query[..2] || read_u16(packet, 4)? != 1 {
        return Err(BAD);
    }
    let flags = read_u16(packet, 2)?;
    if flags & 0x8000 == 0 || flags & 0x7800 != 0 {
        return Err(BAD);
    }
    let (mut p, mut q) = (12, 12);
    let actual = name(packet, &mut p, packet.len())?;
    let expected = name(query, &mut q, query.len())?;
    if !actual.eq_ignore_ascii_case(&expected) || packet.get(p..p + 4) != query.get(q..q + 4) {
        return Err(BAD);
    }
    Ok(flags)
}

fn parse_record(
    packet: &[u8],
    kind: u16,
    start: usize,
    end: usize,
    ttl: u32,
) -> Answer<Option<Value>> {
    let length = end - start;
    let mut p = start;
    let value = match kind {
        1 if length == 4 => {
            json!({"type":"A","address":Ipv4Addr::new(packet[p],packet[p+1],packet[p+2],packet[p+3]).to_string(),"ttl":ttl})
        }
        28 if length == 16 => {
            let bytes: [u8; 16] = packet[p..end].try_into().map_err(|_| BAD)?;
            json!({"type":"AAAA","address":Ipv6Addr::from(bytes).to_string(),"ttl":ttl})
        }
        1 | 28 => return Err(BAD),
        2 | 5 | 12 => {
            let value = name(packet, &mut p, end)?;
            if p != end {
                return Err(BAD);
            }
            json!({"type":match kind {2=>"NS",5=>"CNAME",_=>"PTR"},"value":value})
        }
        15 if length >= 3 => {
            let priority = read_u16(packet, p)?;
            p += 2;
            let exchange = name(packet, &mut p, end)?;
            if p != end {
                return Err(BAD);
            }
            json!({"type":"MX","priority":priority,"exchange":exchange})
        }
        33 if length >= 7 => {
            let priority = read_u16(packet, p)?;
            let weight = read_u16(packet, p + 2)?;
            let port = read_u16(packet, p + 4)?;
            p += 6;
            let target = name(packet, &mut p, end)?;
            if p != end {
                return Err(BAD);
            }
            json!({"type":"SRV","priority":priority,"weight":weight,"port":port,"name":target})
        }
        6 => {
            let nsname = name(packet, &mut p, end)?;
            let hostmaster = name(packet, &mut p, end)?;
            if end - p != 20 {
                return Err(BAD);
            }
            json!({"type":"SOA","nsname":nsname,"hostmaster":hostmaster,"serial":read_u32(packet,p)?,
                "refresh":read_u32(packet,p+4)?,"retry":read_u32(packet,p+8)?,"expire":read_u32(packet,p+12)?,"minttl":read_u32(packet,p+16)?})
        }
        16 => {
            let mut entries = Vec::new();
            while p < end {
                entries.push(char_string(packet, &mut p, end)?);
            }
            json!({"type":"TXT","entries":entries})
        }
        35 if length >= 7 => {
            let order = read_u16(packet, p)?;
            let preference = read_u16(packet, p + 2)?;
            p += 4;
            let flags = char_string(packet, &mut p, end)?;
            let service = char_string(packet, &mut p, end)?;
            let regexp = char_string(packet, &mut p, end)?;
            let replacement = name(packet, &mut p, end)?;
            if p != end {
                return Err(BAD);
            }
            json!({"type":"NAPTR","order":order,"preference":preference,"flags":flags,"service":service,"regexp":regexp,"replacement":replacement})
        }
        257 if length >= 2 => {
            let critical = packet[p];
            p += 1;
            let tag = char_string(packet, &mut p, end)?;
            let value: String = packet[p..end].iter().map(|b| char::from(*b)).collect();
            let mut record = json!({"type":"CAA","critical":critical});
            if tag == "type" || tag == "critical" {
                return Err(BAD);
            }
            record[&tag] = json!(value);
            record
        }
        52 if length >= 3 => {
            json!({"type":"TLSA","usage":packet[p],"selector":packet[p+1],"match":packet[p+2],"data":packet[p+3..end]})
        }
        15 | 33 | 35 | 257 | 52 => return Err(BAD),
        _ => return Ok(None),
    };
    Ok(Some(value))
}
fn decode(packet: &[u8], query: &[u8], kind: u16) -> Answer<Vec<Value>> {
    let flags = header(packet, query)?;
    if flags & 0x0200 != 0 {
        return Err(BAD);
    }
    match flags & 15 {
        0 => {}
        1 => return Err("EFORMERR"),
        2 => return Err("ESERVFAIL"),
        3 => return Err("ENOTFOUND"),
        4 => return Err("ENOTIMP"),
        5 => return Err("EREFUSED"),
        _ => return Err(BAD),
    }
    let count = read_u16(packet, 6)?;
    let mut cursor = 12;
    let question = name(packet, &mut cursor, packet.len())?;
    cursor += 4;
    let mut records = Vec::new();
    let mut aliases = vec![question];
    let mut candidates = Vec::new();
    for _ in 0..count {
        let owner = name(packet, &mut cursor, packet.len())?;
        let ty = read_u16(packet, cursor)?;
        let class = read_u16(packet, cursor + 2)?;
        let ttl = read_u32(packet, cursor + 4)?;
        let len = read_u16(packet, cursor + 8)? as usize;
        cursor += 10;
        let end = cursor + len;
        if end > packet.len() {
            return Err(BAD);
        }
        if class == 1
            && (kind == 255 || ty == kind || ty == 5)
            && let Some(value) = parse_record(packet, ty, cursor, end, ttl)?
        {
            candidates.push((owner, ty, value));
        }
        cursor = end;
    }
    // Follow only answer names reachable from the question through CNAMEs.
    // Bound traversal by the number of answers, not by data supplied by the peer.
    for _ in 0..candidates.len().min(128) {
        let mut changed = false;
        for (owner, ty, value) in &candidates {
            if *ty == 5
                && aliases.iter().any(|n| n.eq_ignore_ascii_case(owner))
                && let Some(target) = value["value"].as_str()
                && !aliases.iter().any(|n| n.eq_ignore_ascii_case(target))
            {
                aliases.push(target.to_owned());
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    for (owner, ty, value) in candidates {
        if (kind == 255 || ty == kind) && aliases.iter().any(|n| n.eq_ignore_ascii_case(&owner)) {
            records.push(value);
        }
    }
    if records.is_empty() {
        Err("ENODATA")
    } else {
        Ok(records)
    }
}

fn bind_ip(server: SocketAddr, local4: Option<IpAddr>, local6: Option<IpAddr>) -> IpAddr {
    if server.is_ipv4() {
        local4.unwrap_or(Ipv4Addr::UNSPECIFIED.into())
    } else {
        local6.unwrap_or(Ipv6Addr::UNSPECIFIED.into())
    }
}
async fn tcp_query(server: SocketAddr, local: IpAddr, query: &[u8]) -> std::io::Result<Vec<u8>> {
    let socket = if server.is_ipv4() {
        TcpSocket::new_v4()?
    } else {
        TcpSocket::new_v6()?
    };
    socket.bind(SocketAddr::new(local, 0))?;
    let mut stream: TcpStream = socket.connect(server).await?;
    stream.write_u16(query.len() as u16).await?;
    stream.write_all(query).await?;
    let len = stream.read_u16().await? as usize;
    let mut packet = vec![0; len];
    stream.read_exact(&mut packet).await?;
    Ok(packet)
}
async fn exchange(server: SocketAddr, local: IpAddr, query: &[u8]) -> Answer<Vec<u8>> {
    let socket = UdpSocket::bind(SocketAddr::new(local, 0))
        .await
        .map_err(|_| "ECONNREFUSED")?;
    socket.connect(server).await.map_err(|_| "ECONNREFUSED")?;
    socket.send(query).await.map_err(|_| "ECONNREFUSED")?;
    let mut packet = vec![0; 65536];
    loop {
        let len = socket.recv(&mut packet).await.map_err(|_| "ECONNREFUSED")?;
        let received = &packet[..len];
        // Ignore datagrams with an unrelated transaction/question.
        if let Ok(flags) = header(received, query) {
            if flags & 0x0200 != 0 {
                return tcp_query(server, local, query)
                    .await
                    .map_err(|_| "ECONNREFUSED");
            }
            packet.truncate(len);
            return Ok(packet);
        }
    }
}

#[allow(clippy::too_many_arguments)] // Mirrors the private JavaScript call.
pub async fn query(
    host: String,
    kind: u16,
    servers: Vec<SocketAddr>,
    local4: Option<IpAddr>,
    local6: Option<IpAddr>,
    timeout_ms: u32,
    tries: u32,
    max_timeout: u32,
) -> Answer<Vec<Value>> {
    let mut random = [0; 2];
    getrandom::fill(&mut random).map_err(|_| "EDESTRUCTION")?;
    let packet = encode(&host, kind, u16::from_be_bytes(random))?;
    if servers.is_empty() {
        return Err("ECONNREFUSED");
    }
    let mut error = "ETIMEOUT";
    for attempt in 0..tries {
        let delay = timeout_ms
            .saturating_mul(2u32.saturating_pow(attempt.min(10)))
            .min(max_timeout);
        for server in &servers {
            match timeout(
                Duration::from_millis(delay as u64),
                exchange(*server, bind_ip(*server, local4, local6), &packet),
            )
            .await
            {
                Ok(Ok(response)) => match decode(&response, &packet, kind) {
                    Ok(value) => return Ok(value),
                    Err(e @ ("ENOTFOUND" | "ENODATA" | "EBADNAME")) => return Err(e),
                    Err(e) => error = e,
                },
                Ok(Err(e)) => error = e,
                Err(_) => error = "ETIMEOUT",
            }
        }
    }
    Err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compressed_answer_and_malformed_pointer() {
        let query = encode("example.test", 1, 123).unwrap();
        let mut response = query.clone();
        response[2] = 0x81;
        response[3] = 0x80;
        response[7] = 1;
        response.extend_from_slice(&[0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 1]);
        assert_eq!(
            decode(&response, &query, 1).unwrap()[0]["address"],
            "192.0.2.1"
        );
        assert_eq!(decode(&response, &query, 1).unwrap()[0]["ttl"], 60);
        let mut pos = 12;
        assert!(
            name(
                &[0; 12].into_iter().chain([0xc0, 0x0c]).collect::<Vec<_>>(),
                &mut pos,
                14
            )
            .is_err()
        );
        response.pop();
        assert!(decode(&response, &query, 1).is_err());
    }
}
