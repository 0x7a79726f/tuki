import Redis from 'ioredis';

const subscriber = new Redis(6379, '127.0.0.1');
const publisher = new Redis(6379, '127.0.0.1');

subscriber.on('message', async (channel, message) => {
    console.log('Received:', channel, message);

    await subscriber.quit();
    await publisher.quit();
});

await subscriber.subscribe('tuki:events');

console.log('Subscribed');

setTimeout(async () => {
    await publisher.publish('tuki:events', 'Hello from Tuki!');
}, 1000);
