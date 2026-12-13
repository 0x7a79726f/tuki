import { Hono } from 'hono';
import { serve } from 'tuki:http';

const app = new Hono();

app.get('/', (c) => c.text('Hello Hono!'));

app.get('/users/:id', (c) => {
    const id = c.req.param('id');

    const user = {
        id,
        name: 'John Doe',
        email: 'john.doe@example.com',
        address: {
            street: '123 Main St',
            city: 'Anytown',
            state: 'CA',
            zip: '12345',
        },
    };

    return c.json(user);
});

const server = serve({
    fetch: app.fetch,
    port: 3000,
});

console.log(`Server running on http://${server.hostname}:${server.port}`);
