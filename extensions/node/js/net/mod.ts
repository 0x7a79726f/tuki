import { Socket } from 'tuki:node-net/socket';
import { Server } from 'tuki:node-net/server';
import { isIP, isIPv4, isIPv6, options } from 'tuki:node-net/common';

export { Socket, Server, isIP, isIPv4, isIPv6 };
export function createServer(options?: any, connectionListener?: Function): Server {
    return new Server(options, connectionListener);
}
export function createConnection(...args: any[]): Socket {
    const [opts] = options(args);
    return new Socket(opts).connect(...args);
}
export const connect = createConnection;

export default { Socket, Server, createServer, createConnection, connect, isIP, isIPv4, isIPv6 };
