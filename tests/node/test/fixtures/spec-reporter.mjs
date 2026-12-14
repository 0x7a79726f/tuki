import assert from 'node:assert';
import { after, before, beforeEach, describe, it, test } from 'node:test';

const events = [];

process.on('exit', () => {
    process.stderr.write(JSON.stringify(events));
});

before(() => {
    events.push('root before');
});

beforeEach((t) => {
    events.push(`root beforeEach ${t.name}`);
});

describe('suite', () => {
    events.push('describe body');

    before(() => {
        events.push('suite before');
    });

    after(() => {
        events.push('suite after');
    });

    it('passes', () => {});

    it('fails', () => {
        assert.strictEqual(1, 2);
    });

    it.skip('skipped', () => {});

    it.todo('unfinished');

    describe('nested', () => {
        it('inner', async () => {});
    });
});

test('parent', async (t) => {
    t.diagnostic('a note');

    await t.test('child', () => {});

    await t.test('callback child', (t, done) => {
        setTimeout(done, 1);
    });
});

test('throws', () => {
    throw new Error('boom');
});

test('uncaught error fails the running test', () => {
    setTimeout(() => {
        throw new Error('late');
    }, 1);

    return new Promise((resolve) => setTimeout(resolve, 50));
});

test('times out', { timeout: 10 }, () => new Promise((resolve) => setTimeout(resolve, 200)));

events.push('module end');
