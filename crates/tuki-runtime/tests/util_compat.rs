#![cfg(feature = "standard")]
mod support;
use support::Fixture;

#[tokio::test]
async fn util_deprecations_and_types() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut runtime,
            "util-compat.mjs",
            r#"
        import util,{deprecate,debuglog} from 'node:util';
        import types,{isPromise,isProxy} from 'node:util/types';
        import * as ns from 'node:util/types';
        import {createRequire} from 'node:module';
        import process from 'node:process';
        import {Buffer} from 'node:buffer';
        const require=createRequire(import.meta.url);
        equal(util.types,types);
        equal(require('util/types'),types);
        equal(require('node:util').deprecate,deprecate);
        equal(util.debug,debuglog);
        let warnings=[];
        process.on('warning',w=>warnings.push(w));
        const obj={x:10,fn:deprecate(function(y){return this.x+y;},'old','DEP_TUKI_TEST')};
        equal(obj.fn(2),12);
        equal(obj.fn(3),13);
        deprecate(()=>1,'same code','DEP_TUKI_TEST')();
        class Original { constructor(x){this.x=x;} }
        const Wrapped=deprecate(Original,'old constructor');
        const value=new Wrapped(42);
        assert(value instanceof Original);
        equal(value.x,42);
        await new Promise(resolve=>process.nextTick(resolve));
        equal(warnings.length,2);
        equal(warnings[0].name,'DeprecationWarning');
        equal(warnings[0].code,'DEP_TUKI_TEST');
        assert(isPromise(Promise.resolve(1)));
        assert(!isPromise({then(){}}));
        assert(!isPromise(Object.create(Promise.prototype)));
        const proxy=new Proxy({}, {get(){throw Error('must not execute trap');}});
        assert(isProxy(proxy));
        assert(!isProxy({}));
        assert(types.isAsyncFunction(async()=>{}));
        assert(types.isGeneratorFunction(function*(){}));
        assert(types.isGeneratorObject((function*(){})()));
        assert(types.isMapIterator(new Map().keys()));
        assert(types.isSetIterator(new Set().values()));
        assert(types.isModuleNamespaceObject(ns));
        assert(types.isUint8Array(Buffer.from('a')));
        assert(!types.isUint8Array({[Symbol.toStringTag]:'Uint8Array'}));
        assert(types.isNativeError(new Error('x')));
        assert(!types.isNativeError(Object.create(Error.prototype)));
        assert(types.isDate(new Date()));
        assert(!types.isDate(Object.create(Date.prototype)));
        assert(types.isBoxedPrimitive(Object(1n)));
        const key=await crypto.subtle.generateKey({name:'HMAC',hash:'SHA-256'},true,['sign']);
        assert(types.isCryptoKey(key));
        assert(!types.isCryptoKey(Object.create(CryptoKey.prototype)));
        equal(util.inspect({[util.inspect.custom](){return 'custom';}}),'custom');
        const map=util.getSystemErrorMap();
        const enoent=[...map].find(([,entry])=>entry[0]==='ENOENT')[0];
        equal(util.getSystemErrorName(enoent),'ENOENT');
        equal(typeof util.getSystemErrorMessage(enoent),'string');
        map.get(enoent)[0]='bad';
        equal(util.getSystemErrorName(enoent),'ENOENT');
        const logger=debuglog('TUKI_UNUSED_SECTION');
        equal(typeof logger.enabled,'boolean');
        logger('test');
    "#,
        )
        .await
        .unwrap();
}
