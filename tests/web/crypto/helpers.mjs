function throwsLike(operation, expected) {
    try {
        operation();
    } catch (error) {
        for (const key of Object.keys(expected)) {
            if (error[key] !== expected[key]) {
                throw new Error(`${key}: ${error[key]} !== ${expected[key]}`);
            }
        }

        return;
    }

    throw new Error('Expected an exception');
}

async function rejectsLike(promise, expected) {
    try {
        await promise;
    } catch (error) {
        for (const key of Object.keys(expected)) {
            if (error[key] !== expected[key]) {
                throw new Error(`${key}: ${error[key]} !== ${expected[key]}`);
            }
        }

        return;
    }

    throw new Error('Expected a rejection');
}

// TextEncoder belongs to the encoding extension, which crypto-only runtimes lack.
function ascii(text) {
    return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

function hex(buffer) {
    return Array.from(new Uint8Array(buffer), (byte) => {
        return byte.toString(16).padStart(2, '0');
    }).join('');
}
export { throwsLike, rejectsLike, ascii, hex };
