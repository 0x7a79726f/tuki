function codeOf(operation) {
    try {
        operation();
    } catch (error) {
        return error.code;
    }

    return 'no error';
}

function report(name, value) {
    console.log(JSON.stringify({ name, value }));
}

module.exports = { codeOf, report };
