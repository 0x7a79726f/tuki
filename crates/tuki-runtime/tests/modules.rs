#![cfg(feature = "standard")]

#[cfg(feature = "typescript")]
#[path = "support/fixture.rs"]
mod support;

#[cfg(feature = "typescript")]
use support::Fixture;

#[cfg(feature = "typescript")]
mod typescript {
    use super::*;

    #[tokio::test]
    async fn in_memory_typescript_uses_the_file_pipeline_and_relative_imports() {
        let fixture = Fixture::new();
        fixture.write("dependency.ts", "export const value: number = 42;");
        let path = fixture.path("not-on-disk.ts");

        tuki_runtime::builder()
            .build()
            .unwrap()
            .execute_main(
                r#"
                    import { value } from './dependency.ts';

                    const result: number = value;

                    if (result !== 42) {
                        throw new Error('Incorrect result');
                    }
                "#,
                path.to_str(),
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn source_maps_belong_to_the_owning_runtime() {
        let fixture = Fixture::new();
        let path = fixture.path("same.ts");
        let mut first = tuki_runtime::builder().build().unwrap();
        let mut second = tuki_runtime::builder().build().unwrap();
        let code = "enum Kind { Value = 1 }\nthrow new Error('first');";
        let shifted = "enum Kind { Value = 1 }\n\n\nthrow new Error('second');";
        let (first, second) = tokio::join!(
            first.execute_main(code, path.to_str()),
            second.execute_main(shifted, path.to_str()),
        );
        let first = first.unwrap_err().to_string();
        let second = second.unwrap_err().to_string();

        assert!(first.contains("same.ts:2:11"), "{first}");
        assert!(second.contains("same.ts:4:11"), "{second}");
    }
}
