import { value, fail } from 'typed';

if (value !== 42) throw new Error('Wrong TypeScript value');

try {
    fail();
} catch (error) {
    if (!error.stack.includes('typed/index.ts:6:')) throw error;
}

console.log('@@TUKI_SCENARIO_COMPLETE@@');
