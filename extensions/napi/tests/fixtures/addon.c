#include <node_api.h>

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

NAPI_MODULE_INIT() {
    napi_value fn;
    CHECK(napi_create_function(env, "add", NAPI_AUTO_LENGTH, add, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "add", fn));
    CHECK(napi_create_function(env, "callJs", NAPI_AUTO_LENGTH, call_js, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "callJs", fn));
    CHECK(napi_create_function(env, "scopes", NAPI_AUTO_LENGTH, scopes, NULL, &fn));
    CHECK(napi_set_named_property(env, exports, "scopes", fn));
    return exports;
}
