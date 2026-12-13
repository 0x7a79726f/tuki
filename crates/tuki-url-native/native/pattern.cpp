#include "pattern.h"
#include "ada.cpp"

#include <memory>

namespace {

TukiString borrowed(std::string_view text) {
    return {reinterpret_cast<const uint8_t*>(text.data()), text.size()};
}

std::string_view view(TukiString text) {
    return text.data ? std::string_view(reinterpret_cast<const char*>(text.data), text.size)
                     : std::string_view{};
}

// Ada's provider interface has static methods and returns bool/optional, so it
// cannot carry an execution error. Each synchronous call installs a stack-owned
// error latch. No VM or pattern state is stored in TLS; nested calls restore it.
thread_local int32_t* current_error = nullptr;

class CallScope {
public:
    explicit CallScope(int32_t& error)
        : previous(current_error)
    {
        current_error = &error;
    }

    ~CallScope() { current_error = previous; }

private:
    int32_t* previous;
};

struct LibRegexProvider {
    using regex_type = std::shared_ptr<void>;

    static std::optional<regex_type> create_instance(std::string_view source, bool ignore_case) {
        int32_t status = 0;
        auto* regex = tuki_regex_compile(borrowed(source), ignore_case, &status);

        if (status < -1 && current_error) {
            *current_error = status;
        }

        if (!regex) {
            return std::nullopt;
        }

        return regex_type(regex, tuki_regex_free);
    }

    static bool regex_match(std::string_view input, const regex_type& regex) {
        auto status = tuki_regex_match(regex.get(), borrowed(input), true, nullptr, nullptr);

        if (status < 0 && current_error) {
            *current_error = status;
        }

        return status == 1;
    }

    static std::optional<std::vector<std::optional<std::string>>> regex_search(
        std::string_view input, const regex_type& regex) {
        std::vector<std::optional<std::string>> captures;
        auto append = [](void* context, TukiString capture, bool present) -> bool {
            auto& values = *static_cast<decltype(captures)*>(context);

            try {
                if (present) {
                    values.emplace_back(view(capture));
                } else {
                    values.emplace_back(std::nullopt);
                }

                return true;
            } catch (...) {
                return false;
            }
        };
        auto status = tuki_regex_match(regex.get(), borrowed(input), false, &captures, append);

        if (status < 0 && current_error) {
            *current_error = status;
        }

        if (status != 1) {
            return std::nullopt;
        }

        return captures;
    }
};

using Pattern = ada::url_pattern<LibRegexProvider>;

ada::url_pattern_input input(const TukiPatternInput& value) {
    if (value.is_string) {
        return view(value.string);
    }

    ada::url_pattern_init result;
    std::optional<std::string>* fields[] = {
        &result.protocol, &result.username, &result.password, &result.hostname,
        &result.port, &result.pathname, &result.search, &result.hash, &result.base_url,
    };

    for (size_t index = 0; index < 9; index++) {
        if (value.components[index].data) {
            *fields[index] = view(value.components[index]);
        }
    }

    return result;
}

} // namespace

extern "C" void* tuki_pattern_create(const TukiPatternInput* value, TukiString base,
    bool ignore_case, int32_t* status) noexcept {
    *status = 0;
    CallScope scope(*status);

    try {
        auto base_view = view(base);
        ada::url_pattern_options options{ignore_case};
        auto result = ada::parse_url_pattern<LibRegexProvider>(input(*value),
            base.data ? &base_view : nullptr, &options);

        if (*status < 0) {
            return nullptr;
        }
        if (!result) {
            *status = -1;
            return nullptr;
        }

        return new Pattern(std::move(*result));
    } catch (...) {
        *status = -3;
        return nullptr;
    }
}

extern "C" void tuki_pattern_free(void* pattern) noexcept {
    delete static_cast<Pattern*>(pattern);
}

extern "C" TukiString tuki_pattern_component(const void* opaque, uint32_t index) noexcept {
    const auto& pattern = *static_cast<const Pattern*>(opaque);
    switch (index) {
    case 0: return borrowed(pattern.get_protocol());
    case 1: return borrowed(pattern.get_username());
    case 2: return borrowed(pattern.get_password());
    case 3: return borrowed(pattern.get_hostname());
    case 4: return borrowed(pattern.get_port());
    case 5: return borrowed(pattern.get_pathname());
    case 6: return borrowed(pattern.get_search());
    case 7: return borrowed(pattern.get_hash());
    default: return {nullptr, 0};
    }
}

extern "C" bool tuki_pattern_has_groups(const void* opaque) noexcept {
    return static_cast<const Pattern*>(opaque)->has_regexp_groups();
}

extern "C" int32_t tuki_pattern_match(void* opaque, const TukiPatternInput* value,
    TukiString base, bool test_only, void* context, TukiResult emit) noexcept {
    int32_t error = 0;
    CallScope scope(error);

    try {
        auto& pattern = *static_cast<Pattern*>(opaque);
        auto base_view = view(base);
        const auto* base_ptr = base.data ? &base_view : nullptr;

        if (test_only) {
            auto result = pattern.test(input(*value), base_ptr);

            if (error < 0) {
                return error;
            }

            return result ? int32_t(*result) : -1;
        }

        auto result = pattern.exec(input(*value), base_ptr);

        if (error < 0) {
            return error;
        }

        if (!result) {
            return -1;
        }

        if (!*result) {
            return 0;
        }

        auto& matched = **result;
        const ada::url_pattern_component_result* components[] = {
            &matched.protocol, &matched.username, &matched.password, &matched.hostname,
            &matched.port, &matched.pathname, &matched.search, &matched.hash,
        };
        const std::vector<std::string>* names[] = {
            &pattern.protocol_component.group_name_list,
            &pattern.username_component.group_name_list,
            &pattern.password_component.group_name_list,
            &pattern.hostname_component.group_name_list,
            &pattern.port_component.group_name_list, &pattern.pathname_component.group_name_list,
            &pattern.search_component.group_name_list, &pattern.hash_component.group_name_list,
        };

        for (uint32_t index = 0; index < 8; index++) {
            const auto& component = *components[index];

            if (!emit(context, index, borrowed(component.input), {nullptr, 0}, true)) {
                return -3;
            }

            for (const auto& name : *names[index]) {
                const auto& capture = component.groups.at(name);

                if (!emit(context, index, borrowed(name),
                        capture ? borrowed(*capture) : TukiString{nullptr, 0}, false)) {
                    return -3;
                }
            }
        }

        return 1;
    } catch (...) {
        return -3;
    }
}
