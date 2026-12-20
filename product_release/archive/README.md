# Product Release Archive

> **HISTORICAL / SUPERSEDED — reviewed 4 Sep 2026.** Every Markdown file under `archive/` was included in the Production-biopsy documentation review. These files preserve point-in-time audits, plans, runbooks, and decisions; they are never current implementation instructions, release status, or PO authority. Do not edit their historical claims to match today.

Current authorities:

- [Release status](../RELEASE_STATUS.md)
- [Roadmap](../ROADMAP.md)
- [Product requirements](../PRODUCT_REQUIREMENTS.md)
- [STT contract](../STT.md)
- [Quality and evidence rules](../QUALITY.md)
- [Release process](../RELEASE_PROCESS.md)
- [Tester guide](../TESTER_GUIDE.md)
- [Tester operations](../TESTER_OPERATIONS.md)
- [Evidence index](../EVIDENCE_INDEX.md)

The 4 Sep 2026 Production findings and accepted remedies are governed by #1259, #1258, #1390, #1404, #1407, #1386, #1263, and #1304. Any archived instruction involving Preview/internal builds, two-transcript retention, old feedback fields, legacy model flags, or prior user-journey proof is superseded.

Commit SHAs cited before the 15 Jul 2026 attribution sanitation remain historical and should be interpreted through [the attribution crosswalk](../evidence/retained/attribution-sanitation-crosswalk.md).

## Current homes for older topics

Use this crosswalk to find current guidance without treating the archived pages
as instructions. The linked destinations are current authorities for the named
topic, not a claim that they reproduce every historical detail. Historical pages
stay in place, unchanged.

| Historical source | Current home or retention reason |
| --- | --- |
| [Active coordination](superseded-docs-2026-08-29/ACTIVE_COORDINATION.md) | [Roadmap](../ROADMAP.md) for current work; [release status](../RELEASE_STATUS.md) for the ship decision. |
| [Operational architecture](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/ARCHITECTURE.operational.md), [codebase map](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/CODEBASE_MAP.md) | [Architecture](../ARCHITECTURE.md) and the [documentation portal](../README.md) for current implementation and ownership. |
| [Environment inventory](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/ENV_INVENTORY.md), [launch environment checklist](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/LAUNCH_ENV_CHECKLIST.md), [secret rotation](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/SECRET_ROTATION_RUNBOOK.md) | [Operations and security](../OPERATIONS_AND_SECURITY.md) and [release process](../RELEASE_PROCESS.md). Do not use the historical environment or rotation instructions. |
| [CI sharding issue record](superseded-docs-2026-08-29/EXECUTIVE_SUMMARY_issue_1130.md) | Retain as issue history. Use [quality](../QUALITY.md) for the current evidence contract. |
| [Internal test protocol](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/INTERNAL_TEST_PROTOCOL.md), [manual hardware validation](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/MANUAL_HARDWARE_VALIDATION.md) | [Tester operations](../TESTER_OPERATIONS.md), [tester guide](../TESTER_GUIDE.md), and [quality](../QUALITY.md). |
| [Ops Health predecessor](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/OPS_HEALTH_DASHBOARD.md) | [Current Ops Health guide](../../ops-health/ops-health.md) and [operations and security](../OPERATIONS_AND_SECURITY.md). |
| [Paid-ops runbook](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/PAID_OPS_HARDENING_RUNBOOK.md), [historical pricing analysis](superseded-docs-2026-08-29/pricing_analysis.md) | [Entitlements and billing](../ENTITLEMENTS_AND_BILLING.md) and [release process](../RELEASE_PROCESS.md); historical pricing research is not a current offer. |
| [Operational PRD](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/PRD.operational.md), [operational features](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/PRODUCT_FEATURES.operational.md), [session progress](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/SPEAKSHARP_SESSION_PROGRESS.operational.md) | [Product requirements](../PRODUCT_REQUIREMENTS.md) and [Progress and next action](../PROGRESS_AND_NEXT_ACTION.md). |
| [Quality metrics](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/QUALITY_METRICS.md), [test inventory](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/RC_TEST_INVENTORY.md), [service levels](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/SERVICE_LEVELS.operational.md), [software quality](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/SOFTWARE_QUALITY.operational.md) | [Quality](../QUALITY.md) and the [STT contract](../STT.md). Historical counts and targets are not current evidence. |
| [RC gates](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/RC_GATES.md), [release recovery](https://github.com/relativityE/speaksharp/blob/9c4e52be8f5b0e7a5ded7037495fdce13aaddf23/product_release/archive/superseded-docs-2026-08-29/RELEASE_RECOVERY.md), [workflow audit](workflows/GITHUB_WORKFLOWS_AUDIT.md), [RC overhaul tracker](workflows/RC_OVERHAUL_TRACKER.md) | [Release process](../RELEASE_PROCESS.md) and [quality](../QUALITY.md) for current rules; keep the old audit and tracker as history. |
| [Operational roadmap](superseded-docs-2026-08-29/ROADMAP.operational.md) | [Roadmap](../ROADMAP.md); the old risk tracker is not the current backlog. |
| [7 December move index](superseded-work-2026-12-07/README.md), [post-RWT recommendations](superseded-work-2026-12-07/post-rwt-product-recommendations-2026-10-16.md) | Retain as move provenance and unadopted research, respectively. Use the [evidence index](../EVIDENCE_INDEX.md) and [roadmap](../ROADMAP.md) to find current evidence and approved work. |

## Physical archive cleanup

[Issue #2151](https://github.com/relativityE/speaksharp/issues/2151) tracks a
separate post-deployment removal review. Some archived YAML files are test or
release-evidence inputs, and some historical Markdown paths are still referenced.
This crosswalk does not approve deleting those files or changing their readers.
