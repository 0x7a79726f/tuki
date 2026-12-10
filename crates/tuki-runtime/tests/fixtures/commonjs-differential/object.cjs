function helper() {
    return 'helper';
}

module.exports = {
    helper,
    value: 4,
    'quoted-name': 5,
    computed: helper(),
};
