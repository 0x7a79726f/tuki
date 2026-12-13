const hostname = Bun.argv[2] ?? '127.0.0.1';
const port = Number(Bun.argv[3] ?? 3000);
const options = { headers: { 'Content-Type': 'text/plain', 'Content-Length': '11' } };

Bun.serve({
    hostname,
    port,
    fetch() {
        return new Response('Hello World', options);
    },
});
