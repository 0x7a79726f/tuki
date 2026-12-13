const addon = require('./addon.node');
function check(condition, message) {
    if (!condition) throw new Error(message);
}
check(addon.add(20, 22) === 42, 'numeric native callback');
check(require('./addon.node') === addon, 'require cache');
check(addon.callJs(() => addon.add(3, 4)) === 7, 'nested JS/native callbacks');
check(addon.scopes(), 'closed handle invalidation');
let thrown;
try {
    addon.add(1);
} catch (error) {
    thrown = error;
}
check(thrown instanceof TypeError && thrown.message === 'Expected two numbers', 'native exception');
const original = new Error('JS exception');
try {
    addon.callJs(() => { throw original; });
    throw new Error('missing exception');
} catch (error) {
    check(error === original, 'JS exception identity');
}
const moduleObject = { exports: {} };
process.dlopen(moduleObject, __dirname + '/addon.node');
check(moduleObject.exports.add(1, 2) === 3, 'process.dlopen');
console.log('Node-API smoke passed');
