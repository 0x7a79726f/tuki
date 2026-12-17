import { Socket } from 'tuki:node-net/socket';
import { Server } from 'tuki:node-net/server';
import {
    BlockList,
    SocketAddress,
    isIP,
    isIPv4,
    isIPv6,
    options,
    getDefaultAutoSelectFamilyAttemptTimeout,
    setDefaultAutoSelectFamilyAttemptTimeout,
} from 'tuki:node-net/common';

export {
    Socket,
    Server,
    BlockList,
    SocketAddress,
    isIP,
    isIPv4,
    isIPv6,
    getDefaultAutoSelectFamilyAttemptTimeout,
    setDefaultAutoSelectFamilyAttemptTimeout,
};
export function createServer(options?: any, connectionListener?: Function): Server {
    return new Server(options, connectionListener);
}
export function createConnection(...args: any[]): Socket {
    const parsed = options(args);
    const opts = parsed[0];
    return new Socket(opts).connect(...args);
}
export const connect = createConnection;

export default {
    Socket,
    Server,
    BlockList,
    SocketAddress,
    createServer,
    createConnection,
    connect,
    isIP,
    isIPv4,
    isIPv6,
    getDefaultAutoSelectFamilyAttemptTimeout,
    setDefaultAutoSelectFamilyAttemptTimeout,
};
