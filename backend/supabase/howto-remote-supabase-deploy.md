# Remote Supabase deployment

The operational source of truth is [Release Process §5](../../product_release/RELEASE_PROCESS.md#5-release-workflows--commands).
Use its separately authorized paths for frontend, Edge, account closure, and exact allowlisted database migrations.
A source merge, a workflow confirmation string, or access to this document does not authorize a production operation.

## Verification

Use the approved workflow's exact run, selected source SHA and operation, then verify the resulting production state
with the required postflight receipt. For database changes, verify only the authorized migration and live behavior in
scope; a passing workflow or a migration-list read alone does not substitute for this check. Use the
[default-off and served-release procedure](../../product_release/RELEASE_PROCESS.md#51-default-off-integration-and-served-release-binding)
where it applies. Never copy production credentials locally.
