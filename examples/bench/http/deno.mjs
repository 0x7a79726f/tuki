const hostname = Deno.args[0] ?? '127.0.0.1';
const port = Number(Deno.args[1] ?? 3000);
const options = { headers: { 'Content-Type': 'text/plain', 'Content-Length': '11' } };

Deno.serve({ hostname, port, onListen() {} }, () => new Response('Hello World', options));
