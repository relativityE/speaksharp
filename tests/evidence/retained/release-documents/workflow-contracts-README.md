# Retained workflow contract fixtures

These exact historical GitHub Actions recipes are inert evidence, not active workflows.
They are used by consolidation parity tests and the workflow source-evidence validator.
They were copied byte-for-byte from the workflow archive at
[`9c4e52be`](https://github.com/relativityE/speaksharp/tree/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/workflows).
This relocation does not alter any hosted workflow, trigger, entitlement, or release gate.

`SHA256SUMS` pins each retained recipe. From the repository root, verify the fixture manifest with
`(cd product_release/evidence/retained/workflow-contracts && shasum -a 256 -c SHA256SUMS)`. The retained recipes and checksum manifest remain at that test-consumed path; this explanatory Markdown is kept with test evidence. The 45 byte-identical archive copies were removed in [#2151](https://github.com/relativityE/speaksharp/issues/2151); the immutable snapshot above preserves the original paths.

## Current fixture inventory — 29 December 2026

#2328/#2326 removed redundant archive material and unused tooling; the checked-in historical workflow recipes here remain inert fixtures for source/consumer parity. Do not update them to mimic the live workflow. The current Stripe 2026 and paid-deletion proof are in the active billing workflow and its tests, not in these archived recipes. Verify the checksum manifest and consumer references before removing any fixture. This README is fixture metadata, not a canonical product document; the current authority is [EVIDENCE_INDEX.md](../../../../product_release/EVIDENCE_INDEX.md) and [RELEASE_PROCESS.md](../../../../product_release/RELEASE_PROCESS.md).

**Manifest reconciliation (29 December 2026):** three entries already mismatch their recorded archive hashes in the reviewed main tree: `account-closure-full-chain-proof.yml`, `account-deletion-local-stack.yml` and `billing-local-stack-journey.yml`. The files and manifest are unchanged by this relocation; the observed hashes match the reviewed main tree. Treat this as a retained-fixture provenance discrepancy, not as verified byte identity to the original archive. Do not rewrite the manifest to hide the mismatch.
