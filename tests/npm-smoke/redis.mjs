import Redis from 'ioredis';

const redis = new Redis({
    host: '127.0.0.1',
    port: 6379,
    connectTimeout: 5000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
    lazyConnect: true,
});

redis.on('connect', () => console.log('[redis] Connected'));
redis.on('ready', () => console.log('[redis] Ready'));
redis.on('error', (err) => console.error('[redis]', err));
redis.on('close', () => console.log('[redis] Closed'));

try {
    await redis.connect();

    console.log('PING:', await redis.ping());

    // Strings
    await redis.set('tuki:test', 'Hello from Tuki!');
    console.log('GET:', await redis.get('tuki:test'));

    // Integers
    await redis.set('tuki:counter', 0);
    console.log('INCR:', await redis.incr('tuki:counter'));

    // Hashes
    await redis.hset('tuki:user', {
        name: 'Twilight',
        runtime: 'Tuki',
    });

    console.log('HGETALL:', await redis.hgetall('tuki:user'));

    // Binary data
    await redis.set('tuki:binary', Buffer.from([0, 127, 128, 255]));
    const expected = Buffer.from([0, 127, 128, 255]);
    const actual = await redis.getBuffer('tuki:binary');
    console.log('Binary:', actual);
    console.log(
        'Binary validation:',
        Buffer.isBuffer(actual),
        actual instanceof Buffer,
        actual instanceof Uint8Array,
        expected.equals(actual),
        actual.toString('hex'),
    );
    if (
        !Buffer.isBuffer(actual) ||
        !(actual instanceof Buffer) ||
        !(actual instanceof Uint8Array) ||
        !expected.equals(actual) ||
        actual.toString('hex') !== '007f80ff'
    ) {
        throw new Error('Redis binary round trip returned invalid Buffer data');
    }

    // Pipelining
    const pipeline = redis.pipeline();

    for (let i = 0; i < 5; i++) {
        pipeline.incr('tuki:counter');
    }

    console.log('Pipeline:', await pipeline.exec());

    // Transactions
    console.log(
        'Transaction:',
        await redis.multi().set('tuki:transaction', 'works').get('tuki:transaction').exec(),
    );

    // Concurrent requests
    console.log('Concurrent:', await Promise.all(Array.from({ length: 10 }, () => redis.ping())));

    await redis.del('tuki:test', 'tuki:counter', 'tuki:user', 'tuki:binary', 'tuki:transaction');

    console.log('All commands completed successfully.');
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    redis.disconnect();
}
