#include <stdint.h>
#include <stddef.h>
#include <string.h>

int32_t add(int32_t a, int32_t b) {
    return a + b;
}

double multiply(double a, double b) {
    return a * b;
}

uint64_t square(uint64_t value) {
    return value * value;
}

const char* greet(void) {
    return "Hello from C!";
}

uint64_t string_length(const char* str) {
    return strlen(str);
}

void increment_buffer(uint8_t* buffer, uint32_t length) {
    for (uint32_t i = 0; i < length; i++) {
        buffer[i]++;
    }
}

void write_integer(int32_t* ptr, int32_t value) {
    *ptr = value;
}

void* echo_pointer(void* ptr) {
    return ptr;
}