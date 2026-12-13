import { serve } from 'tuki:http';

const server = serve({
    fetch(req: Request) {
        console.log('Request received:', req.method, req.url);
        return new Response('Hello World', {
            headers: { 'Content-Type': 'text/plain' },
        });
    },
});

console.log(`Server running at http://${server.hostname}:${server.port}/`);
