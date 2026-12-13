import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';

const hostname = process.argv[2] ?? '127.0.0.1';
const port = Number(process.argv[3] ?? 3000);
const body = Buffer.from('Hello World');
const headers = { 'Content-Type': 'text/plain', 'Content-Length': '11' };

createServer((request, response) => {
    response.writeHead(200, headers);
    response.end(body);
}).listen(port, hostname);
