# node:net

The TCP adapter uses the private transport from tuki:tcp. Socket is a Duplex;
Server is an EventEmitter. No separate TCP engine is maintained here.

Supported in this first pass: createServer, createConnection/connect, TCP
listen/connect overloads, host and family selection, custom single-address
lookup, local bind options, pre-connect writes, stream backpressure, FIN and
half-open connections, server close and connection counts, timeout, ref/unref,
TCP_NODELAY, keepalive, address information and IP predicates.

Not yet supported: Unix sockets, Windows named pipes, inherited handles,
BlockList, SocketAddress, reconnecting the same Socket, onread, reusePort,
server listen AbortSignal, and Node's exact autoSelectFamily race and
connectionAttempt event semantics. System resolver errors and exact callback
ordering still need differential validation. TCP is not TLS.

The private module remains inaccessible to ordinary scripts.
