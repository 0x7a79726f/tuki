import vm from 'node:vm';

const array = vm.runInNewContext('[]');

console.log(Array.isArray(array)); // true
console.log(array instanceof Array); // false
