let error;

try {
    require('./main.mjs');
} catch (caught) {
    error = caught;
}

module.exports = error.code;
