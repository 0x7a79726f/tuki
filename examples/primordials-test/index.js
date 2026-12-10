const fail = () => {
    throw new Error('Modified built-in');
};

Array.prototype.map = fail;
Array.prototype.join = fail;
Object.getOwnPropertyDescriptors = fail;
JSON.stringify = fail;
Map.prototype.entries = fail;
Set.prototype.has = fail;
String.prototype.repeat = fail;
RegExp.prototype.exec = fail;

console.log({
    message: 'Still working!',
    values: [1, 2, 3],
});
