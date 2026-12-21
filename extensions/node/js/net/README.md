# node:net

The TCP adapter uses the private transport from tuki:tcp. `Socket` is a `Duplex` stream. `Server` is an `EventEmitter`. No separate TCP engine is maintained here.

The adapter supports createServer, createConnection/connect, TCP
listen/connect overloads, host and family selection, custom single-address
lookup, local bind options, pre-connect writes, stream backpressure, FIN and
half-open connections, server close and connection counts, timeout, ref/unref,
TCP_NODELAY, keepalive, address information and IP predicates. The default
address-attempt timeout is 250 ms and can be read or changed with
getDefaultAutoSelectFamilyAttemptTimeout and setDefaultAutoSelectFamilyAttemptTimeout.
For ordinary system DNS connections without an explicit family, local address,
or custom lookup, the transport alternates address families and applies the
configured timeout to each attempt except the last. A per-connect option can
override the timeout. This is not full Node autoSelectFamily parity.

Servers and clients support Unix domain sockets on Linux and macOS and local named pipes
on Windows. Windows pipes use the default OS access controls. Custom pipe permissions and
TCP-style half-close semantics are unsupported on Windows. Inherited handles,
reconnecting the same Socket, onread, reusePort,
server listen AbortSignal, and Node's exact autoSelectFamily race and
connectionAttempt event semantics are unsupported. Resolver errors and callback ordering may differ from Node.

`BlockList` supports individual IPv4 and IPv6 addresses, ranges, subnets and CIDR rules.
`SocketAddress` supports IP address and port parsing. The `blockList` option rejects
blocked TCP peers. Outbound connections with a block list currently resolve a single
address before connecting; automatic family fallback is not supported in this case.

The private module remains inaccessible to ordinary scripts.
