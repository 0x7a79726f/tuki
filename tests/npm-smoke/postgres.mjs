import pg from 'pg';

const { Pool } = pg;

const pool = new Pool({
    host: '127.0.0.1',
    port: 5432,
    user: 'tuki',
    password: 'tuki',
    database: 'tuki',
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 2000,
});

pool.on('connect', () => console.log('[pg] Connected'));
pool.on('error', (err) => console.error('[pg]', err));

try {
    // Basic query
    console.log('SELECT:', (await pool.query('SELECT 1 AS value')).rows);

    // Parameterized query
    console.log(
        'Parameters:',
        (await pool.query('SELECT $1::text AS name, $2::integer AS age', ['Twilight', 22])).rows,
    );

    // Prepared statements
    for (let i = 0; i < 3; i++) {
        const result = await pool.query({
            name: 'tuki-prepared-test',
            text: 'SELECT $1::integer * 2 AS value',
            values: [i],
        });

        console.log('Prepared:', result.rows);
    }

    // PostgreSQL type parsing
    console.log(
        'Types:',
        (
            await pool.query(`
        SELECT
            42::integer AS integer,
            3.14::float8 AS float,
            true AS boolean,
            '{"runtime":"tuki"}'::jsonb AS json,
            ARRAY[1, 2, 3] AS array,
            NOW() AS timestamp,
            NULL AS nullable
    `)
        ).rows,
    );

    // Binary payload
    const bytes = Buffer.from([0, 127, 128, 255]);

    const binary = (await pool.query('SELECT $1::bytea AS data', [bytes])).rows[0].data;

    console.log('Binary:', binary);
    console.log('Is Buffer:', Buffer.isBuffer(binary));
    console.log('Binary matches:', bytes.equals(binary));

    // Transaction
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        await client.query(`
            CREATE TEMP TABLE tuki_test (
                id SERIAL PRIMARY KEY,
                name TEXT NOT NULL
            ) ON COMMIT DROP
        `);

        await client.query('INSERT INTO tuki_test (name) VALUES ($1), ($2)', ['Alice', 'Bob']);

        console.log(
            'Transaction:',
            (await client.query('SELECT * FROM tuki_test ORDER BY id')).rows,
        );

        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }

    // Concurrent queries and connection pooling
    const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) => pool.query('SELECT $1::integer AS value', [i])),
    );

    console.log(
        'Concurrent:',
        results.map((r) => r.rows[0].value),
    );

    console.log('Pool:', {
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
    });

    console.log('All PostgreSQL tests completed.');
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    await pool.end();
}
