#include <node_api.h>
#include <stdlib.h>

#define CHECK(call) do { if ((call) != napi_ok) return NULL; } while (0)

static napi_value add(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value args[2], result;
    double a, b;
    CHECK(napi_get_cb_info(env, info, &argc, args, NULL, NULL));
    if (argc != 2) {
        CHECK(napi_throw_type_error(env, NULL, "Expected two numbers"));
        return NULL;
    }
    CHECK(napi_get_value_double(env, args[0], &a));
    CHECK(napi_get_value_double(env, args[1], &b));
    CHECK(napi_create_double(env, a + b, &result));
    return result;
}

static napi_value call_js(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1], recv, result;
    CHECK(napi_get_cb_info(env, info, &argc, args, NULL, NULL));
    CHECK(napi_get_undefined(env, &recv));
    CHECK(napi_call_function(env, recv, args[0], 0, NULL, &result));
    return result;
}

static napi_value scopes(napi_env env, napi_callback_info info) {
    (void)info;
    napi_handle_scope scope;
    napi_value value, result;
    CHECK(napi_open_handle_scope(env, &scope));
    CHECK(napi_create_double(env, 42, &value));
    CHECK(napi_close_handle_scope(env, scope));
    CHECK(napi_get_boolean(env, napi_get_value_double(env, value, &(double){0}) == napi_invalid_arg, &result));
    return result;
}


static napi_value escaped(napi_env env, napi_callback_info info) {
    (void)info;
    napi_escapable_handle_scope scope;
    napi_value value, escaped_value;
    CHECK(napi_open_escapable_handle_scope(env, &scope));
    CHECK(napi_create_string_utf8(env, "escaped", NAPI_AUTO_LENGTH, &value));
    CHECK(napi_escape_handle(env, scope, value, &escaped_value));
    CHECK(napi_close_escapable_handle_scope(env, scope));
    return escaped_value;
}

static napi_value reference_roundtrip(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value value, result;
    napi_ref reference;
    uint32_t count;
    CHECK(napi_get_cb_info(env, info, &argc, &value, NULL, NULL));
    CHECK(napi_create_reference(env, value, 1, &reference));
    CHECK(napi_reference_ref(env, reference, &count));
    if (count != 2) return NULL;
    CHECK(napi_reference_unref(env, reference, &count));
    CHECK(napi_get_reference_value(env, reference, &result));
    CHECK(napi_delete_reference(env, reference));
    return result;
}

static napi_value make_buffer(napi_env env, napi_callback_info info) {
    (void)info;
    napi_value value;
    unsigned char *data;
    CHECK(napi_create_buffer(env, 4, (void **)&data, &value));
    data[0] = 1; data[1] = 2; data[2] = 3; data[3] = 4;
    return value;
}

static napi_value make_view(napi_env env, napi_callback_info info) {
    (void)info;
    napi_value buffer, view;
    unsigned char *data;
    CHECK(napi_create_arraybuffer(env, 8, (void **)&data, &buffer));
    data[2] = 42;
    CHECK(napi_create_typedarray(env, napi_uint8_array, 3, buffer, 2, &view));
    return view;
}

static napi_value make_bigint(napi_env env, napi_callback_info info) {
    (void)info;
    napi_value result;
    uint64_t words[] = { 1, 1 };
    CHECK(napi_create_bigint_words(env, 0, 2, words, &result));
    return result;
}

static napi_value class_constructor(napi_env env, napi_callback_info info) {
    napi_value self, target, number;
    size_t argc = 1;
    CHECK(napi_get_new_target(env, info, &target));
    if (!target) {
        CHECK(napi_throw_type_error(env, NULL, "Use new"));
        return NULL;
    }
    CHECK(napi_get_cb_info(env, info, &argc, &number, &self, NULL));
    CHECK(napi_set_named_property(env, self, "value", number));
    return self;
}

static napi_value class_get(napi_env env, napi_callback_info info) {
    napi_value self, value;
    CHECK(napi_get_cb_info(env, info, NULL, NULL, &self, NULL));
    CHECK(napi_get_named_property(env, self, "value", &value));
    return value;
}

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    napi_threadsafe_function tsfn;
    napi_ref completion_callback;
    int result;
} async_data;

static void execute_async(napi_env env, void *raw) {
    (void)env;
    async_data *data = raw;
    data->result = 42;
    if (data->tsfn) {
        napi_call_threadsafe_function(data->tsfn, NULL, napi_tsfn_nonblocking);
        napi_release_threadsafe_function(data->tsfn, napi_tsfn_release);
    }
}

static void complete_async(napi_env env, napi_status status, void *raw) {
    async_data *data = raw;
    napi_value value;
    if (data->completion_callback) {
        napi_value callback, receiver;
        if (napi_get_reference_value(env, data->completion_callback, &callback) == napi_ok &&
            napi_get_undefined(env, &receiver) == napi_ok) {
            napi_call_function(env, receiver, callback, 0, NULL, NULL);
        }
        napi_delete_reference(env, data->completion_callback);
    }
    if (status == napi_ok && napi_create_int32(env, data->result, &value) == napi_ok) {
        napi_resolve_deferred(env, data->deferred, value);
    } else if (napi_create_string_utf8(env, "async work failed", NAPI_AUTO_LENGTH, &value) == napi_ok) {
        napi_reject_deferred(env, data->deferred, value);
    }
    napi_delete_async_work(env, data->work);
    free(data);
}

static napi_value async_roundtrip(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value args[4], promise, name, work_name;
    async_data *data = calloc(1, sizeof(*data));
    if (!data) return NULL;
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
        napi_get_undefined(env, &work_name) != napi_ok ||
        napi_create_promise(env, &data->deferred, &promise) != napi_ok ||
        napi_create_string_utf8(env, "nativeSmoke", NAPI_AUTO_LENGTH, &name) != napi_ok) {
        free(data);
        return NULL;
    }
    if (argc > 1) work_name = args[1];
    if (argc > 0 && napi_create_threadsafe_function(env, args[0], NULL, name, 1, 1,
        NULL, NULL, NULL, NULL, &data->tsfn) != napi_ok) {
        free(data);
        return NULL;
    }
    if (argc > 3 &&
        napi_create_reference(env, args[3], 1, &data->completion_callback) != napi_ok) {
        goto fail;
    }
    if (napi_create_async_work(env, promise, work_name, execute_async, complete_async, data,
        &data->work) != napi_ok) {
        goto fail;
    }
    if (argc > 2) {
        napi_value receiver;
        if (napi_get_undefined(env, &receiver) != napi_ok ||
            napi_call_function(env, receiver, args[2], 0, NULL, NULL) != napi_ok) {
            goto fail;
        }
    }
    if (napi_queue_async_work(env, data->work) != napi_ok) {
        goto fail;
    }
    return promise;

fail:
    if (data->tsfn) napi_release_threadsafe_function(data->tsfn, napi_tsfn_abort);
    if (data->work) napi_delete_async_work(env, data->work);
    if (data->completion_callback) napi_delete_reference(env, data->completion_callback);
    free(data);
    return NULL;
}

static napi_value fatal_exception(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value error;
    if (napi_get_cb_info(env, info, &argc, &error, NULL, NULL) != napi_ok || argc < 1) {
        return NULL;
    }
    napi_fatal_exception(env, error);
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    CHECK(napi_create_function(env, "add", NAPI_AUTO_LENGTH, add, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "add", fn));
    CHECK(napi_create_function(env, "callJs", NAPI_AUTO_LENGTH, call_js, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "callJs", fn));
    CHECK(napi_create_function(env, "scopes", NAPI_AUTO_LENGTH, scopes, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "scopes", fn));
    CHECK(napi_create_function(env, "escaped", NAPI_AUTO_LENGTH, escaped, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "escaped", fn));
    CHECK(napi_create_function(env, "referenceRoundtrip", NAPI_AUTO_LENGTH, reference_roundtrip, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "referenceRoundtrip", fn));
    CHECK(napi_create_function(env, "makeBuffer", NAPI_AUTO_LENGTH, make_buffer, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "makeBuffer", fn));
    CHECK(napi_create_function(env, "makeView", NAPI_AUTO_LENGTH, make_view, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "makeView", fn));
    CHECK(napi_create_function(env, "makeBigInt", NAPI_AUTO_LENGTH, make_bigint, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "makeBigInt", fn));
    CHECK(napi_create_function(env, "asyncRoundtrip", NAPI_AUTO_LENGTH, async_roundtrip, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "asyncRoundtrip", fn));
    CHECK(napi_create_function(env, "fatalException", NAPI_AUTO_LENGTH, fatal_exception, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "fatalException", fn));
    napi_property_descriptor method = { "get", NULL, class_get, NULL, NULL, NULL, napi_default_method, NULL };
    CHECK(napi_define_class(env, "NativeClass", NAPI_AUTO_LENGTH, class_constructor, NULL, 1, &method, &fn));
    CHECK(napi_set_named_property(env, exports, "NativeClass", fn));
    return exports;
}
