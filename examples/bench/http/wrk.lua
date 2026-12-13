-- A static request has one in-flight exchange per connection: no HTTP pipelining.
local threads = {}

function setup(thread)
    threads[#threads + 1] = thread
end

function init()
    successful = 0
    non200 = 0
    invalidBody = 0
end

function response(status, headers, body)
    if status ~= 200 then
        non200 = non200 + 1
    elseif body ~= "Hello World" then
        invalidBody = invalidBody + 1
    else
        successful = successful + 1
    end
end

function done(summary, latency, requests)
    local good, badStatus, badBody = 0, 0, 0
    for _, thread in ipairs(threads) do
        good = good + thread:get("successful")
        badStatus = badStatus + thread:get("non200")
        badBody = badBody + thread:get("invalidBody")
    end
    io.write(string.format(
        '\n@@TUKI_HTTP@@{"durationSeconds":%.9f,"completedRequests":%d,' ..
        '"successfulRequests":%d,"non200":%d,"invalidBody":%d,"bytes":%d,' ..
        '"latencyMs":{"mean":%.9f,"p50":%.9f,"p90":%.9f,"p99":%.9f,"max":%.9f},' ..
        '"errors":{"connect":%d,"read":%d,"write":%d,"timeout":%d}}\n',
        summary.duration / 1000000, summary.requests, good, badStatus, badBody, summary.bytes,
        latency.mean / 1000, latency:percentile(50) / 1000,
        latency:percentile(90) / 1000, latency:percentile(99) / 1000, latency.max / 1000,
        summary.errors.connect, summary.errors.read, summary.errors.write, summary.errors.timeout
    ))
end
