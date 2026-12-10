const a = 1;
const c = 2;

module.exports = {
    a,
    get accessor() {
        return c;
    },
    c,
};
