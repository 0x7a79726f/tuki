import {
    Agent,
    globalAgent,
    ClientRequest,
    IncomingMessage,
    OutgoingMessage,
    ServerResponse,
    HttpServer as Server,
    METHODS,
    STATUS_CODES,
    maxHeaderSize,
    validateHeaderName,
    validateHeaderValue,
} from 'tuki:node-http/core';
export {
    Agent,
    globalAgent,
    ClientRequest,
    IncomingMessage,
    OutgoingMessage,
    ServerResponse,
    Server,
    METHODS,
    STATUS_CODES,
    maxHeaderSize,
    validateHeaderName,
    validateHeaderValue,
};
export function createServer(options?: any, listener?: Function): Server {
    return new Server(options, listener);
}
export function request(input?: any, options?: any, callback?: Function): ClientRequest {
    return new ClientRequest(input, options, callback);
}
export function get(input?: any, options?: any, callback?: Function): ClientRequest {
    const req = request(input, options, callback);
    req.end();
    return req;
}
export default {
    Agent,
    globalAgent,
    ClientRequest,
    IncomingMessage,
    OutgoingMessage,
    ServerResponse,
    Server,
    METHODS,
    STATUS_CODES,
    maxHeaderSize,
    validateHeaderName,
    validateHeaderValue,
    createServer,
    request,
    get,
};
