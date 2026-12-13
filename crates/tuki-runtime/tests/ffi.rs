#![cfg(feature = "standard")]

mod support;
use support::Fixture;

#[tokio::test]
async fn ffi_calls_and_memory() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    // These C functions are provided by the platform's system C library.
    let path = if cfg!(windows) {
        "'msvcrt.dll'"
    } else {
        "null"
    };
    let script = r#"
        import ffi, { DynamicLibrary, dlopen, dlsym, dlclose, getRawPointer } from 'node:ffi';
        import { Buffer } from 'node:buffer';
        import { createRequire } from 'node:module';
        equal(createRequire(import.meta.url)('node:ffi').dlopen, dlopen);
        const { lib, functions } = dlopen(__PATH__, {
            abs: {arguments:['i32'],return:'i32'},
            memset: {arguments:['pointer','i32','__SIZE__'],return:'pointer'},
            strlen: {arguments:['string'],return:'__SIZE__'},
        });
        try {
            assert(lib instanceof DynamicLibrary);
            equal(functions.abs(-42),42);
            equal(functions.abs.pointer,dlsym(lib,'abs'));
            equal(lib.getFunction('abs',{arguments:['int32'],return:'int32'}),functions.abs);
            equal(functions.strlen('hello'),__FIVE__);
            const bytes=new Uint8Array(32);
            const ptr=getRawPointer(bytes);
            assert(ptr>0n);
            equal(getRawPointer(bytes.subarray(4)),ptr+4n);
            equal(functions.memset(bytes.subarray(4,8),65,__FOUR__),ptr+4n);
            equal(bytes[3],0);
            equal(bytes[4],65);
            equal(bytes[7],65);
            equal(bytes[8],0);
            ffi.setInt32(ptr,1,-12345);
            equal(ffi.getInt32(ptr,1),-12345);
            ffi.setUint64(ptr,8,18446744073709551615n);
            equal(ffi.getUint64(ptr,8),18446744073709551615n);
            ffi.setInt64(ptr,8,-9007199254740993n);
            equal(ffi.getInt64(ptr,8),-9007199254740993n);
            ffi.setFloat64(ptr,16,Math.PI);
            equal(ffi.getFloat64(ptr,16),Math.PI);
            ffi.exportString('abc',ptr,32);
            equal(ffi.toString(ptr),'abc');
            equal(ffi.toString(0n),null);
            const copy=ffi.toBuffer(ptr,4);
            assert(Buffer.isBuffer(copy));
            equal(copy.toString('utf8',0,3),'abc');
            copy[0]=90;
            equal(bytes[0],97);
            ffi.exportArrayBufferView(new Uint8Array([1,2,3]),ptr,3);
            equal(bytes[0],1);
            equal(bytes[2],3);
            equal(new Uint8Array(ffi.toArrayBuffer(ptr,3))[1],2);
            let invalid=0;
            for(const fn of [
                ()=>functions.abs(1.5),
                ()=>functions.abs(2147483648),
                ()=>functions.abs(),
                ()=>lib.getFunction('abs',{arguments:['f64'],return:'i32'}),
                ()=>ffi.getInt32(0n),
                ()=>ffi.toArrayBuffer(ptr,4,false),
                ()=>ffi.exportString('abc',ptr,3),
            ]){try{fn();}catch{invalid++;}}
            equal(invalid,7);
        } finally { dlclose(lib); }
        lib.close();
        let closed=false;
        try{functions.abs(-2);}catch{closed=true;}
        assert(closed);
    "#
    .replace("__PATH__", path)
    .replace("__SIZE__", if usize::BITS == 64 { "u64" } else { "u32" })
    .replace("__FIVE__", if usize::BITS == 64 { "5n" } else { "5" })
    .replace("__FOUR__", if usize::BITS == 64 { "4n" } else { "4" });
    Fixture::new()
        .run_entry(&mut runtime, "ffi.mjs", &script)
        .await
        .unwrap();
}
