#include <node_api.h>
#include <uv.h>
#include <assert.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

typedef struct {
    uv_async_t async;
    uv_timer_t timer;
    napi_env env;
    napi_deferred done;
    int async_calls;
    int timer_calls;
    int closed;
} roundtrip;

static void closed(uv_handle_t *handle) {
    roundtrip *data = handle->data;
    assert(uv_is_closing(handle));
    if (++data->closed == 2) {
        napi_handle_scope scope;
        assert(napi_open_handle_scope(data->env, &scope) == napi_ok);
        napi_value result;
        assert(data->async_calls == 1);
        assert(data->timer_calls == 2);
        assert(napi_create_int32(data->env, 42, &result) == napi_ok);
        assert(napi_resolve_deferred(data->env, data->done, result) == napi_ok);
        assert(napi_close_handle_scope(data->env, scope) == napi_ok);
        free(data);
    }
}

static void on_async(uv_async_t *handle) {
    roundtrip *data = uv_handle_get_data((uv_handle_t *)handle);
    assert(handle->data == data);
    assert(handle->loop == uv_handle_get_loop((uv_handle_t *)handle));
    assert(uv_handle_get_type((uv_handle_t *)handle) == UV_ASYNC);
    assert(uv_is_active((uv_handle_t *)handle));
    ++data->async_calls;
    uv_close((uv_handle_t *)handle, closed);
    assert(uv_is_closing((uv_handle_t *)handle));
}

static void on_timer(uv_timer_t *handle) {
    roundtrip *data = handle->data;
    assert(uv_is_active((uv_handle_t *)handle));
    if (++data->timer_calls == 2) {
        assert(uv_timer_stop(handle) == 0);
        assert(!uv_is_active((uv_handle_t *)handle));
        uv_close((uv_handle_t *)handle, closed);
    }
}

static void *send_async(void *raw) {
    roundtrip *data = raw;
    for (int i = 0; i < 100; ++i) {
        assert(uv_async_send(&data->async) == 0);
    }
    return NULL;
}

static napi_value run(napi_env env, napi_callback_info info) {
    (void)info;
    uv_loop_t *loop, *second;
    assert(napi_get_uv_event_loop(env, &loop) == napi_ok);
    assert(loop != NULL);
    assert(napi_get_uv_event_loop(env, &second) == napi_ok && loop == second);
    assert(uv_handle_size(UV_ASYNC) == sizeof(uv_async_t));
    assert(uv_handle_size(UV_TIMER) == sizeof(uv_timer_t));
    assert(uv_handle_size(UV_HANDLE) == sizeof(uv_handle_t));
    assert(strcmp(uv_handle_type_name(UV_TIMER), "timer") == 0);
    uint64_t before = uv_hrtime();
    uv_update_time(loop);
    assert(uv_hrtime() >= before);
    uint64_t now = uv_now(loop);
    uv_update_time(loop);
    assert(uv_now(loop) >= now);

    roundtrip *data = calloc(1, sizeof(*data));
    assert(data);
    data->env = env;
    napi_value promise;
    assert(napi_create_promise(env, &data->done, &promise) == napi_ok);

    assert(uv_async_init(loop, &data->async, on_async) == 0);
    uv_handle_set_data((uv_handle_t *)&data->async, data);
    assert(data->async.data == data);
    assert(uv_has_ref((uv_handle_t *)&data->async));
    uv_unref((uv_handle_t *)&data->async);
    assert(!uv_has_ref((uv_handle_t *)&data->async));
    uv_ref((uv_handle_t *)&data->async);
    assert(uv_has_ref((uv_handle_t *)&data->async));

    assert(uv_timer_init(loop, &data->timer) == 0);
    data->timer.data = data;
    assert(!uv_is_active((uv_handle_t *)&data->timer));
    assert(uv_timer_again(&data->timer) == UV_EINVAL);
    assert(uv_timer_start(&data->timer, on_timer, 10, 10) == 0);
    assert(uv_timer_get_repeat(&data->timer) == 10);
    uv_timer_set_repeat(&data->timer, 1);
    assert(uv_timer_get_repeat(&data->timer) == 1);
    assert(uv_timer_again(&data->timer) == 0);
    uv_update_time(loop);
    assert(uv_timer_get_due_in(&data->timer) <= 1);
    uv_unref((uv_handle_t *)&data->timer);
    assert(!uv_has_ref((uv_handle_t *)&data->timer));
    uv_ref((uv_handle_t *)&data->timer);

    // Join before returning to JS: all sends precede the first callback, so
    // the runtime must coalesce them into one event regardless of scheduling.
    pthread_t worker;
    assert(pthread_create(&worker, NULL, send_async, data) == 0);
    assert(pthread_join(worker, NULL) == 0);
    assert(data->async_calls == 0 && data->timer_calls == 0);
    return promise;
}

typedef struct {
    uv_async_t async;
    uv_timer_t timer;
    int closed;
} unref_data;

static void on_unreferenced(uv_handle_t *handle) {
    unref_data *data = handle->data;
    if (++data->closed == 2) {
        free(data);
        puts("libuv cleanup passed");
        fflush(stdout);
    }
}

static void cleanup(void *raw) {
    unref_data *data = raw;
    uv_close((uv_handle_t *)&data->async, on_unreferenced);
    uv_close((uv_handle_t *)&data->timer, on_unreferenced);
}

static void unexpected_timer(uv_timer_t *handle) {
    (void)handle;
    abort();
}

static napi_value unreferenced(napi_env env, napi_callback_info info) {
    (void)info;
    uv_loop_t *loop;
    assert(napi_get_uv_event_loop(env, &loop) == napi_ok);
    unref_data *data = calloc(1, sizeof(*data));
    assert(data);
    assert(uv_async_init(loop, &data->async, NULL) == 0);
    data->async.data = data;
    uv_unref((uv_handle_t *)&data->async);
    assert(uv_timer_init(loop, &data->timer) == 0);
    data->timer.data = data;
    assert(uv_timer_start(&data->timer, unexpected_timer, 60000, 0) == 0);
    uv_unref((uv_handle_t *)&data->timer);
    assert(napi_add_env_cleanup_hook(env, cleanup, data) == napi_ok);
    napi_value result;
    assert(napi_get_undefined(env, &result) == napi_ok);
    return result;
}

typedef struct {
    uv_async_t async;
    uv_timer_t timer;
    napi_env env;
    napi_deferred done;
    int closed;
} cancel_data;

static void cancelled_close(uv_handle_t *handle) {
    cancel_data *data = handle->data;
    if (++data->closed == 2) {
        napi_handle_scope scope;
        napi_value result;
        assert(napi_open_handle_scope(data->env, &scope) == napi_ok);
        assert(napi_get_boolean(data->env, true, &result) == napi_ok);
        assert(napi_resolve_deferred(data->env, data->done, result) == napi_ok);
        assert(napi_close_handle_scope(data->env, scope) == napi_ok);
        free(data);
    }
}

static void unexpected_async(uv_async_t *handle) {
    (void)handle;
    abort();
}

static napi_value cancel(napi_env env, napi_callback_info info) {
    (void)info;
    uv_loop_t *loop;
    assert(napi_get_uv_event_loop(env, &loop) == napi_ok);
    cancel_data *data = calloc(1, sizeof(*data));
    assert(data);
    data->env = env;
    napi_value promise;
    assert(napi_create_promise(env, &data->done, &promise) == napi_ok);
    assert(uv_async_init(loop, &data->async, unexpected_async) == 0);
    data->async.data = data;
    assert(uv_async_send(&data->async) == 0);
    uv_unref((uv_handle_t *)&data->async);
    uv_close((uv_handle_t *)&data->async, cancelled_close);
    assert(uv_timer_init(loop, &data->timer) == 0);
    data->timer.data = data;
    assert(uv_timer_start(&data->timer, unexpected_timer, 0, 0) == 0);
    uv_unref((uv_handle_t *)&data->timer);
    uv_close((uv_handle_t *)&data->timer, cancelled_close);
    assert(data->closed == 0);
    return promise;
}

static napi_value default_loop_id(napi_env env, napi_callback_info info) {
    (void)info;
    napi_value result;
    assert(napi_create_bigint_uint64(env, (uintptr_t)uv_default_loop(), &result) == napi_ok);
    return result;
}

static napi_value loop_id(napi_env env, napi_callback_info info) {
    (void)info;
    uv_loop_t *loop;
    assert(napi_get_uv_event_loop(env, &loop) == napi_ok);
    napi_value result;
    assert(napi_create_bigint_uint64(env, (uintptr_t)loop, &result) == napi_ok);
    return result;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        {"run", NULL, run, NULL, NULL, NULL, napi_default, NULL},
        {"unreferenced", NULL, unreferenced, NULL, NULL, NULL, napi_default, NULL},
        {"loopId", NULL, loop_id, NULL, NULL, NULL, napi_default, NULL},
        {"defaultLoopId", NULL, default_loop_id, NULL, NULL, NULL, napi_default, NULL},
        {"cancel", NULL, cancel, NULL, NULL, NULL, napi_default, NULL},
    };
    assert(napi_define_properties(env, exports, 5, methods) == napi_ok);
    return exports;
}
