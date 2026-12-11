assert(probeBoot === 42);
assert(consumerSecret === 42);
assert(!('probeLoads' in globalThis));

const probe = await import('probe');

assert(probe === (await import('probe:api')));
assert(probeLoads === 1);
assert(probe.answer === 42);
assert(probe.double(21) === 42);
assert((await probe.later(41)) === 42);
assert(probe.increment() === 1);
assert(probe.increment() === 2);
probe.remember(() => 42);

let rejected = false;

try {
    await probe.fail();
} catch (error) {
    rejected = error.message.includes('fixture native rejection');
}

assert(rejected);

for (const name of ['tuki:probe/ops', 'probe-private', 'tuki:probe/private']) {
    let denied = false;

    try {
        await import(name);
    } catch {
        denied = true;
    }

    assert(denied, name);
}

let missing = false;

try {
    probe.missingState();
} catch (error) {
    missing = error.message.includes('Required native state is absent');
}

assert(missing);
