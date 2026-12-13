import { serve } from 'tuki:http';
import { Elysia } from 'elysia';
import { serverTiming } from '@elysia/server-timing';

const app = new Elysia()
    .use(serverTiming())
    .get('/', () => 'Hello Elysia')
    .get('/users/:id', (c) => {
        const id = c.params.id;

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

        return user;
    });

const server = serve({
    port: 3000,
    fetch: app.fetch,
});

console.log(`Server running on http://${server.hostname}:${server.port}`);
