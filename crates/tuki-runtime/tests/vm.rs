#![cfg(feature = "standard")]
#[path = "support/execute.rs"]
mod execute;
mod support;
use execute::run;

#[tokio::test]
async fn vm_realms_and_repeated_scripts() {
    run(r#"
        import vm, { Script, createContext, isContext, runInContext } from 'node:vm';
        const shared = { n: 1 };
        const sandbox = { count: 1, shared };
        equal(createContext(sandbox), sandbox);
        equal(createContext(sandbox), sandbox);
        equal(isContext(sandbox), true);
        equal(isContext({}), false);
        const script = new Script('count += 2; shared.n++; count');
        equal(script.runInContext(sandbox), 3);
        equal(sandbox.count, 3);
        equal(script.runInContext(sandbox), 5);
        equal(shared.n, 3);
        equal(runInContext('Array', sandbox) === Array, false);
        equal(Array.isArray(runInContext('[]', sandbox)), true);
        equal(runInContext('[]', sandbox) instanceof Array, false);
        equal(runInContext('typeof process', sandbox), 'undefined');
        runInContext('let lexical = 12; var newGlobal = 3', sandbox);
        equal(runInContext('lexical', sandbox), 12);
        equal(sandbox.newGlobal, 3);
        sandbox.count = 40;
        equal(runInContext('count', sandbox), 40);
        const increment = vm.compileFunction('count++', [], { parsingContext: sandbox });
        increment();
        equal(runInContext('count', sandbox), 41);
        equal(sandbox.count, 41);
        runInContext('delete shared', sandbox);
        equal('shared' in sandbox, false);
        equal(vm.runInNewContext('1 + 2'), 3);
        globalThis.vmMainTest = 7;
        equal(vm.runInThisContext('vmMainTest'), 7);
        delete globalThis.vmMainTest;
    "#)
    .await;
}

#[tokio::test]
async fn vm_direct_context_functions_and_errors() {
    run(r#"
        import vm from 'node:vm';
        const context = vm.createContext(vm.constants.DONT_CONTEXTIFY);
        equal(vm.runInContext('globalThis', context), context);
        context.factor = 3;
        const fn = vm.compileFunction('return factor * x', ['x'], { parsingContext: context });
        equal(fn(4), 12);
        equal(fn instanceof Function, false);
        equal(fn instanceof vm.runInContext('Function', context), true);
        const mainFn = vm.compileFunction('return x + 1', ['x']);
        equal(mainFn(4), 5);
        equal(mainFn.name, '');
        let syntax = false;
        try { new vm.Script('const ='); } catch (error) { syntax = error instanceof SyntaxError; }
        equal(syntax, true);
        let timeout = false;
        try { vm.runInContext('1', context, { timeout: 1 }); }
        catch (error) { timeout = error.code === 'ERR_NOT_IMPLEMENTED'; }
        equal(timeout, true);
        equal(vm.runInContext('2', context), 2);
        let imported = false;
        try { await vm.runInContext('import("node:fs")', context); }
        catch (error) { imported = error.code === 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING'; }
        equal(imported, true);
        let importedMain = false;
        try { await vm.runInThisContext('import("node:fs")'); }
        catch (error) { importedMain = error.code === 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING'; }
        equal(importedMain, true);
    "#)
    .await;
}
