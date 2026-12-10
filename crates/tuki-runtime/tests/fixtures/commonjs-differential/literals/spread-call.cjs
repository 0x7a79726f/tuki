const a = 1;
const c = 2;

function create() {
    return {};
}

module.exports = { a, ...create(), c };
