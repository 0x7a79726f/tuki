# node:dns

The callback and promise APIs share the default resolver, result ordering and
server configuration. Independent Resolver instances have their own server
list, local address, timeout, retry and cancellation settings.

lookup() and lookupService() call the operating system resolver on blocking
workers. resolve(), resolve4/6(), resolveAny(), resolveCaa/Cname/Mx/Naptr/Ns/
Ptr/Soa/Srv/Tlsa/Txt(), and reverse() send DNS requests independently of the
system host database. The wire implementation checks transaction IDs,
questions, reply sources, compression pointers and RDATA lengths, and retries
truncated UDP responses over TCP. Internationalized hostname conversion, IPv4/IPv6 server addresses and custom DNS
ports are supported.

DNS record queries use Tuki's own wire implementation rather than c-ares. DNSSEC validation,
search-domain expansion for record queries, EDNS, adaptive retry scheduling,
complete c-ares error parity and platform-specific resolver configuration
(such as macOS scoped resolvers) are not covered. Unix default servers are
read from `/etc/resolv.conf`. Windows uses adapter DNS server addresses.
Record lookups do not use a public fallback resolver when no server is configured.

## node:dns/tuki

```js
import { prefetch, getCacheStats } from 'node:dns/tuki';
prefetch('example.com', 443);
console.log(getCacheStats());
```

The per-runtime outbound OS lookup cache is shared by TCP, UDP hostname
resolution and Fetch's reqwest resolver. It holds up to 256 hostname entries
for 30 seconds, coalesces in-flight lookups and is independent of port.
Failed lookups are not cached. TCP connection failure invalidates the
completed entry. Fetch and UDP do not invalidate cache entries on transport errors.
Literal IPs bypass the cache. Prefetch does not keep an otherwise idle runtime
alive. The function returns nothing. Cache statistics count hostname resolution
requests (including prefetch) rather than HTTP requests or sockets.

The standard Node `lookup()` and `resolve*()` APIs bypass this connection cache. Custom `Resolver` server settings do not affect OS connection resolution.
