let failure;

try {
    crypto.getRandomValues(new Uint8Array(65537));
} catch (error) {
    failure = error;
}

if (failure?.name !== 'QuotaExceededError' || failure.requested !== null) {
    throw new Error('QuotaExceededError.requested should be null');
}
