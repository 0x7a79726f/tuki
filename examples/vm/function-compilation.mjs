import vm from 'node:vm';

const context = vm.createContext({ multiplier: 10 });

const multiply = vm.compileFunction('return x * multiplier', ['x'], { parsingContext: context });

console.log(multiply(5)); // 50
