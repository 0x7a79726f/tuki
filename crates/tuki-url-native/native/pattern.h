#pragma once

#include <cstddef>
#include <cstdint>

// A null pointer denotes an absent dictionary member. Present strings, including
// empty strings, borrow UTF-8 storage until the enclosing bridge call returns.
struct TukiString {
    const uint8_t* data;
    size_t size;
};

struct TukiPatternInput {
    bool is_string;
    TukiString string;
    TukiString components[9];
};

using TukiCapture = bool (*)(void*, TukiString, bool);
using TukiResult = bool (*)(void*, uint32_t, TukiString, TukiString, bool);

// Creation writes 0 on success. Matching returns 0 or 1. Negative status values
// mean invalid input (-1), regex execution limit (-2), or native failure (-3).
extern "C" {
void* tuki_regex_compile(TukiString, bool, int32_t*) noexcept;
void tuki_regex_free(void*) noexcept;
int32_t tuki_regex_match(void*, TukiString, bool, void*, TukiCapture) noexcept;

void* tuki_pattern_create(const TukiPatternInput*, TukiString, bool, int32_t*) noexcept;
void tuki_pattern_free(void*) noexcept;
TukiString tuki_pattern_component(const void*, uint32_t) noexcept;
bool tuki_pattern_has_groups(const void*) noexcept;
int32_t tuki_pattern_match(void*, const TukiPatternInput*, TukiString, bool,
    void*, TukiResult) noexcept;
}
