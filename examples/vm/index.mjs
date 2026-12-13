import vm from 'node:vm';

const context = vm.createContext({ count: 0 });
const script = new vm.Script('++count');

console.log(script.runInContext(context)); // 1
console.log(script.runInContext(context)); // 2

console.log(context.count); // 2
