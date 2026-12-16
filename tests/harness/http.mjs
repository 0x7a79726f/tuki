import { connect } from 'node:net';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';

// A raw HTTP/1 client keeps server tests independent of http.Agent and fetch pooling.
export async function httpConnection(port) {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    let buffered = Buffer.alloc(0);
    let pending;
    let failure;

    function receive() {
        if (pending === undefined) return;
        const end = buffered.indexOf('\r\n\r\n');
        if (end < 0) return;
        const lines = buffered.subarray(0, end).toString('latin1').split('\r\n');
        const status = Number(lines.shift().split(' ')[1]);
        const headers = {};
        for (const line of lines) {
            const colon = line.indexOf(':');
            headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
        }
        const length = Number(headers['content-length'] ?? 0);
        if (buffered.length < end + 4 + length) return;
        const body = buffered.subarray(end + 4, end + 4 + length);
        buffered = buffered.subarray(end + 4 + length);
        const { resolve } = pending;
        pending = undefined;
        resolve({ status, headers, body });
    }

    socket.on('data', (chunk) => {
        buffered = Buffer.concat([buffered, chunk]);
        receive();
    });
    function fail(error) {
        failure = error;
        pending?.reject(error);
        pending = undefined;
    }
    socket.on('error', fail);
    socket.on('end', () => fail(new Error('HTTP connection ended before the response completed')));

    return {
        async request(path = '/', { method = 'GET', headers = {}, body = '' } = {}) {
            if (failure) throw failure;
            if (pending !== undefined) throw new Error('The fixture does not pipeline requests');
            const response = new Promise((resolve, reject) => {
                pending = { resolve, reject };
            });
            let request = `${method} ${path} HTTP/1.1\r\n`;
            const names = Object.keys(headers).map((name) => name.toLowerCase());
            if (!names.includes('host')) request += 'Host: localhost\r\n';
            for (const [name, value] of Object.entries(headers)) request += `${name}: ${value}\r\n`;
            socket.write(request + '\r\n' + body);
            receive();
            return response;
        },
        async close() {
            if (socket.closed) return;
            const closed = new Promise((resolve) => socket.once('close', resolve));
            socket.destroy();
            await closed;
        },
    };
}
