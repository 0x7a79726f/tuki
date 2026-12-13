import { serve } from 'tuki:http';

const hostname = process.argv[2] ?? '127.0.0.1';
const port = Number(process.argv[3] ?? 3000);
const body = new TextEncoder().encode('Hello World');
const options = { headers: { 'Content-Type': 'text/plain', 'Content-Length': '11' } };

serve({
    hostname,
    port,
    fetch() {
        return new Response(body, options);
    },
});
