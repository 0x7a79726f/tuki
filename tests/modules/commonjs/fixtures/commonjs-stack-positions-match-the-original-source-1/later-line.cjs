#!/usr/bin/env tuki

function fail() {
    throw new Error('later');
}

fail();
