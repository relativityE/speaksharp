# Retained workflow contract fixtures

These exact historical GitHub Actions recipes are inert evidence, not active workflows.
They are used by consolidation parity tests and the workflow source-evidence validator.
They were copied byte-for-byte from the workflow archive at
[`9c4e52be`](https://github.com/relativityE/speaksharp/tree/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/workflows).
This relocation does not alter any hosted workflow, trigger, entitlement, or release gate.

`SHA256SUMS` pins each retained recipe. From this directory, verify with
`shasum -a 256 -c SHA256SUMS`. The 45 byte-identical archive copies were removed in [#2151](https://github.com/relativityE/speaksharp/issues/2151); the immutable snapshot above preserves the original paths.
