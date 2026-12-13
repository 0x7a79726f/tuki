use std::{hint::black_box, time::Instant};

const INPUTS: [&str; 4] = [
    "https://user:password@example.test:8443/catalog/items?page=2&tag=a+b#details",
    "https://名.test/a/../b?name=💩&empty=&duplicate=1&duplicate=2",
    "http://[2001:db8::1]:8080/a%20b?q=%EF%BF%BD",
    "file:///home/example/project/index.ts",
];

fn measure(name: &str, operation: impl Fn(usize) -> usize) {
    const ITERATIONS: usize = 100_000;
    let mut checksum = 0;
    let start = Instant::now();

    for index in 0..ITERATIONS {
        checksum += black_box(operation(black_box(index)));
    }

    println!(
        "{name},{ITERATIONS},{},{checksum}",
        start.elapsed().as_nanos()
    );
}

fn main() {
    println!("case,iterations,nanoseconds,checksum");

    for round in 0..7 {
        let ada = || {
            measure("ada-construct", |index| {
                tuki_url_native::Url::parse(INPUTS[index % INPUTS.len()], None)
                    .unwrap()
                    .href()
                    .len()
            });
            measure("ada-base", |index| {
                let input = if index % 2 == 0 {
                    "../items/123?q=a+b"
                } else {
                    "./other?q=2"
                };

                tuki_url_native::Url::parse(input, Some(INPUTS[0]))
                    .unwrap()
                    .href()
                    .len()
            });
        };
        let rust = || {
            measure("url-construct", |index| {
                url::Url::parse(INPUTS[index % INPUTS.len()])
                    .unwrap()
                    .as_str()
                    .len()
            });
            measure("url-base", |index| {
                let input = if index % 2 == 0 {
                    "../items/123?q=a+b"
                } else {
                    "./other?q=2"
                };
                let base = url::Url::parse(INPUTS[0]).unwrap();

                base.join(input).unwrap().as_str().len()
            });
        };

        if round % 2 == 0 {
            ada();
            rust();
        } else {
            rust();
            ada();
        }
    }
}
