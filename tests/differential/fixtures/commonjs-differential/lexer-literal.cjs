const a = 1;
const b = 2;
const d = { spread: true };

module.exports = {
    a,
    ...d,
    b: require('./object.cjs'),
    c: 'not detected because the previous value bails',
};
