import { serve } from 'tuki:http';

const server = serve({
    fetch(_req: Request) {
        return new Response('Hello World', {
            headers: { 'Content-Type': 'text/plain' },
        });
    },
});

console.log(`Server running at http://${server.hostname}:${server.port}/`);
