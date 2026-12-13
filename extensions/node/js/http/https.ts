import tls from 'node:tls';
import { Agent as HttpAgent, ClientRequest, setupServer } from 'tuki:node-http/core';
export class Agent extends HttpAgent {
    defaultPort = 443;
    protocol = 'https:';
    createConnection(options: any, callback?: Function): any {
        return tls.connect(options, callback);
    }
}
export const globalAgent = new Agent();
export class Server extends tls.Server {
    timeout: number;
    headersTimeout: number;
    requestTimeout: number;
    keepAliveTimeout: number;
    constructor(options: any = {}, listener?: Function) {
        super({ ...options, allowHalfOpen: true, ALPNProtocols: ['http/1.1'] });
        setupServer(this, options, listener, true);
    }
}
export function createServer(options: any, listener?: Function): Server {
    return new Server(options, listener);
}
export function request(input?: any, options?: any, callback?: Function): ClientRequest {
    return new ClientRequest(input, options, callback, 'https:', globalAgent);
}
export function get(input?: any, options?: any, callback?: Function): ClientRequest {
    const req = request(input, options, callback);
    req.end();
    return req;
}
export default { Agent, globalAgent, Server, createServer, request, get };
