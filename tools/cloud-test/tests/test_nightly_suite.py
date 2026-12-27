"""Nightly AHT suite (tools/cloud-test/nightly): its node:test files run inside the package unit tests.

The suite's verdict, budget, limit and oracle code is plain CommonJS. This test runs its node:test
files and requires every one of them to pass, with none skipped, so a change to the nightly code is checked by the
same offline run as the rest of the package. The negative controls (nightly/negative-controls/run.cjs) rewrite files
and run in the same kind of disposable copy as the tests.
"""
from contextlib import contextmanager
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NIGHTLY = ROOT / "nightly"
# Each nightly test file's leaf-test count lives in its own nightly/test-counts/<name>.count file, so adding tests edits
# only that file and parallel PRs stop colliding on one shared total.
COUNT_VALUE = re.compile(r"[1-9][0-9]*\n")
COUNTS_DIR = NIGHTLY / "test-counts"
COUNT_REPORTER = ROOT / "tests" / "nightly_test_counts.mjs"
REPO = ROOT.parents[1]
# Every nightly test file run in the isolated copy, named. Deleting a test
# file and its count file must also remove it here, in review.
NIGHTLY_TEST_FILES = (
    "account-lookup.test.cjs",
    "account-reservation.test.cjs",
    "additional-nightly-admission.test.cjs",
    "admin-transport.test.cjs",
    "approved-admin-origin.test.cjs",
    "billing-sandbox-receipt.test.cjs",
    "billing.test.cjs",
    "cleanup-attempts.test.cjs",
    "cleanup.test.cjs",
    "coaching-fallback-grants.test.cjs",
    "coaching-row-diagnostics.test.cjs",
    "collect-hosted-browser-dispositions.test.cjs",
    "disposable-occurrence-store.test.cjs",
    "fail-codes.test.cjs",
    "harness-mapping.test.cjs",
    "hosted-browser-issuer-admission-order.test.cjs",
    "hosted-browser-issuer-transport.test.cjs",
    "hosted-coaching-browser.test.cjs",
    "hosted-coaching-entry.test.cjs",
    "hosted-coaching-plan.test.cjs",
    "hosted-coaching-readback.test.cjs",
    "hosted-j8-cli.test.cjs",
    "hosted-j8-launcher.test.cjs",
    "hosted-nightly-report-cli.test.cjs",
    "hosted-nightly-report.test.cjs",
    "hosted-occurrence.test.cjs",
    "hosted-ordinary-entry.test.cjs",
    "hosted-sandbox-admission-cli.test.cjs",
    "hosted-stripe-admission.test.cjs",
    "hosted-trial-crossing-entry.test.cjs",
    "j1c-j1d-own-negatives.test.cjs",
    "j1f-j7d-sandbox-receipt.test.cjs",
    "j4-cases.test.cjs",
    "j8-live-adapters.test.cjs",
    "j8-nightly-entry.test.cjs",
    "j8-receipt-mapping.test.cjs",
    "j8-telemetry-diagnostic.test.cjs",
    "journey-plan.test.cjs",
    "launch-diagnostics.test.cjs",
    "leg-proof.test.cjs",
    "leg-verdicts.test.cjs",
    "limits.test.cjs",
    "make-browser-authority.test.cjs",
    "make-nightly-authority-files.test.cjs",
    "manual-admission-input.test.cjs",
    "manual-child-claim.test.cjs",
    "manual-occurrence.test.cjs",
    "nightly-all-legs-run.test.cjs",
    "nightly-cache-provenance.test.cjs",
    "nightly-checkout-history.test.cjs",
    "nightly-child-secrets.test.cjs",
    "nightly-cleanup-record.test.cjs",
    "nightly-cleanup-writer-cli.test.cjs",
    "nightly-continuation-graph.test.cjs",
    "nightly-duration-gate.test.cjs",
    "nightly-failed-legs.test.cjs",
    "nightly-lane-timing.test.cjs",
    "nightly-manual-selection.test.cjs",
    "nightly-offline-module-contracts.test.cjs",
    "nightly-recovery-converge-cli.test.cjs",
    "nightly-recovery-converge.test.cjs",
    "nightly-recovery-readback.test.cjs",
    "nightly-recovery-record.test.cjs",
    "nightly-run-inventory-claim.test.cjs",
    "nightly-run-inventory-target.test.cjs",
    "nightly-run-inventory-write-cli.test.cjs",
    "nightly-schedule-fixture.test.cjs",
    "nightly-schedule-report-path.test.cjs",
    "nightly-state-claim.test.cjs",
    "nightly-subset-plan-state.test.cjs",
    "nightly-two-verdicts.test.cjs",
    "occurrence-key.test.cjs",
    "oracles.test.cjs",
    "ordinary-browser-budget.test.cjs",
    "ordinary-browser-command.test.cjs",
    "ordinary-launch-facts.test.cjs",
    "ordinary-readback-split.test.cjs",
    "ordinary-readback.test.cjs",
    "ordinary-row-diagnostics.test.cjs",
    "ordinary-take-witness-wiring.test.cjs",
    "ordinary-take-witness.test.cjs",
    "plan-subtests-retained.test.cjs",
    "planned-checks.test.cjs",
    "playwright-cache-exact.test.cjs",
    "preserved-unattributed-feedback.test.cjs",
    "prior-cleanup-gate.test.cjs",
    "prior-cleanup-read.test.cjs",
    "prior-cleanup-run-inventory.test.cjs",
    "readback-hold-codes.test.cjs",
    "regression-live-cli.test.cjs",
    "regression-live-executor.test.cjs",
    "regression-sequence.test.cjs",
    "residue-inventory.test.cjs",
    "retention-stack-receipt.test.cjs",
    "reviewed-source-compatibility.test.cjs",
    "row-causes.test.cjs",
    "run-owned-browser.test.cjs",
    "same-run-ordinary-child.test.cjs",
    "schedule-fixture-carrier.test.cjs",
    "schedule-node-contract.test.cjs",
    "scheduled-node-preflight.test.cjs",
    "scheduled-node-selection.test.cjs",
    "signed-human-review.test.cjs",
    "standing-additional-window.test.cjs",
    "telemetry-refusal-evidence.test.cjs",
    "test-selection.test.cjs",
    "trial-continuation.test.cjs",
    "trial-crossing-step.test.cjs",
    "trial-refusal-call-plan.test.cjs",
    "trial-refusal-receipts.test.cjs",
    "weekly-billing-hosted-receipt.test.cjs",
    "weekly-billing-parity.test.cjs",
)


def declared_test_counts(nightly, counts_dir=COUNTS_DIR):
    """Every listed test file the run must report, with its declared leaf-test count. Any gap is an error."""
    declared, problems = {}, []
    present = sorted(path.name for path in (nightly / "tests").glob("*.test.cjs"))
    problems.extend(f"{name}: listed in NIGHTLY_TEST_FILES but missing" for name in sorted(set(NIGHTLY_TEST_FILES) - set(present)))
    problems.extend(f"{name}: present but not listed in NIGHTLY_TEST_FILES" for name in sorted(set(present) - set(NIGHTLY_TEST_FILES)))
    expected_counts = {name[:-len(".test.cjs")] + ".count" for name in NIGHTLY_TEST_FILES}
    found_counts = {path.name for path in counts_dir.iterdir()} if counts_dir.is_dir() else set()
    problems.extend(f"{name}: count file without a listed test file" for name in sorted(found_counts - expected_counts))
    for name in present:
        count = counts_dir / (name[:-len(".test.cjs")] + ".count")
        text = count.read_text(encoding="utf-8") if count.is_file() and not count.is_symlink() else ""
        if not COUNT_VALUE.fullmatch(text):
            problems.append(f"{name}: needs {count.name} holding one positive integer")
        else:
            declared[name] = int(text)
    return declared, problems


def count_mismatches(declared, observed):
    """Each declared file must report exactly its count, all passing; a file that reports nothing is missing."""
    by_name = {}
    for file, row in observed.items():
        by_name.setdefault(Path(file).name, []).append(row)
    problems = []
    for name, want in sorted(declared.items()):
        rows = by_name.pop(name, [])
        got = rows[0] if len(rows) == 1 else {"pass": 0, "fail": 0, "skip": 0, "todo": 0, "reports": len(rows)}
        if got != {"pass": want, "fail": 0, "skip": 0, "todo": 0}:
            problems.append(f"{name}: declared {want}, observed {got}")
    problems.extend(f"{name}: reported tests but is not an enumerated test file" for name in sorted(by_name))
    return problems


class NightlySuiteFailure(AssertionError):
    # The evidence reporter publishes a fixed code, never this exception's message.
    def __init__(self, code, detail):
        super().__init__(detail)
        self.nightly_failure_code = code


class NightlySuite(unittest.TestCase):
    @contextmanager
    def isolated_copy(self):
        # The tests and the seeded breaks run only in a private disposable copy.
        env = {"PATH": os.environ.get("PATH", ""), "NODE_OPTIONS": "", "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_CONFIG_GLOBAL": os.devnull}
        with tempfile.TemporaryDirectory(prefix="nightly-suite-") as scratch:
            top = Path(scratch).resolve()
            copy = top / "tools" / "cloud-test"
            shutil.copytree(ROOT, copy, ignore=shutil.ignore_patterns("__pycache__", "node_modules"))
            shutil.copytree(REPO / "tests" / "live", top / "tests" / "live",
                            ignore=shutil.ignore_patterns("__pycache__", "node_modules"))
            # Copy real source dependencies of the offline tests, not canned workflow or billing answers.
            for name in (
                "scripts/production-release-policy.mjs",
                "scripts/rwt-automated-evaluation.mts",
                "scripts/rwt-finalize-receipt.mts",
                "frontend/src/services/telemetry/coachingDiagnosticReceipt.ts",
                "frontend/src/services/telemetry/coachingFallbackCodes.ts",
                "scripts/ci/playwright-cache-exact.sh",
                "scripts/ci/playwright-cache-identity.sh",
                ".github/actions/setup-environment/action.yml",
                ".github/workflows/ci.yml",
                "package.json",
                "pnpm-lock.yaml",
                "scripts/billing-qualification/qualify.ts",
                "scripts/lib/releaseEvidenceEligibility.mjs",
                ".github/workflows/nightly-node.yml",
                ".github/workflows/rc-gates.yml",
                ".github/workflows/canary.yml",
                ".github/workflows/nightly-local-retention-stack.yml",
                ".github/workflows/nightly-ordinary-journey.yml",
                ".github/workflows/nightly-stripe-test-qualification.yml",
                ".github/workflows/billing-local-stack-journey.yml",
                "playwright.nightly-deployed.config.ts",
                "backend/supabase/functions/get-ai-suggestions/providerRetry.ts",
                "tests/billing/user-journey/localStackReceipt.mjs",
                "tests/billing/user-journey/deletionReceipt.mjs",
                "tests/billing/user-journey/localStackResources.mjs",
                "tests/billing/user-journey/journeySteps.mjs",
                "tests/billing/user-journey/paidLoopSteps.mjs",
            ):
                target = top / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(REPO / name, target)
            # Reuse only the installed compiler and YAML parser for the static source-drift tests.
            (top / "node_modules").mkdir()
            for package in ("typescript", "js-yaml"):
                dependency = (REPO / "node_modules" / package).resolve(strict=True)
                (top / "node_modules" / package).symlink_to(dependency, target_is_directory=True)
            # The real finalizer runs as its own process, as in the nightly: `node_modules/.bin/tsx scripts/rwt-automated-evaluation.mts`.
            (top / "node_modules" / ".bin").mkdir()
            (top / "node_modules" / ".bin" / "tsx").symlink_to((REPO / "node_modules" / ".bin" / "tsx").resolve(strict=True))
            nightly = copy / "nightly"
            yield nightly, env

    def test_every_nightly_node_test_passes_and_none_is_skipped(self):
        with self.isolated_copy() as (nightly, env):
            files = sorted(str(p) for p in (nightly / "tests").glob("*.test.cjs"))
            self.assertTrue(files, "no nightly test files found")
            # Read the checked-in counts and reporter bytes themselves so a
            # change to only a count file or the reporter is consumed by this exact test, not by a private copy.
            declared, problems = declared_test_counts(nightly)
            if problems:
                raise NightlySuiteFailure("count-declaration", "\n".join(problems))
            counts_path = nightly.parent / "nightly-test-counts.json"
            reporter = nightly.parent / "nightly-count-reporter.mjs"
            reporter.write_bytes(COUNT_REPORTER.read_bytes())
            try:
                r = subprocess.run(["node", "--test", "--test-reporter=tap", "--test-reporter-destination=stdout",
                                    f"--test-reporter={reporter}", f"--test-reporter-destination={counts_path}", *files],
                                   capture_output=True, text=True, cwd=nightly, env=env, timeout=180)
            except subprocess.TimeoutExpired as error:
                raise NightlySuiteFailure("node-timeout", "Nightly Node tests exceeded 180 seconds") from error
            observed = json.loads(counts_path.read_text(encoding="utf-8")) if counts_path.exists() else {}
        failures = re.findall(r"(?m)^ *not ok .*\n(?:^(?! *# Subtest:| *ok | *not ok ).*\n)*", r.stdout)
        if r.returncode != 0:
            raise NightlySuiteFailure("node-nonzero", "\n".join(failures)[-5000:] + r.stdout[-500:] + r.stderr[-1000:])
        mismatches = count_mismatches(declared, observed)
        if mismatches:
            raise NightlySuiteFailure("file-count-mismatch", "\n".join(mismatches))
        total = sum(declared.values())
        counts = {k: int(v) for k, v in re.findall(r"^# (tests|pass|fail|skipped|todo|cancelled) (\d+)$", r.stdout, re.M)}
        expected = {"tests": total, "pass": total, "fail": 0, "skipped": 0, "todo": 0, "cancelled": 0}
        if counts != expected:
            raise NightlySuiteFailure("tap-count-mismatch", f"Observed {counts}; expected {expected}")

    def test_every_nightly_module_is_covered_by_a_test_file(self):
        modules = sorted(p.relative_to(NIGHTLY).as_posix() for p in NIGHTLY.rglob("*.cjs")
                         if "tests" not in p.relative_to(NIGHTLY).parts and "negative-controls" not in p.relative_to(NIGHTLY).parts)
        sources = list((NIGHTLY / "tests").glob("*.test.cjs"))
        tests = "\n".join(p.read_text(encoding="utf-8") for p in sources)
        uncovered = [m for m in modules if f"'../{m}'" not in tests]
        self.assertEqual(uncovered, [])


if __name__ == "__main__":
    if sys.argv[1:2] == ["--negative-controls"]:
        # Preserve the caller-relative output path rather than writing into the temporary tree.
        import argparse
        parser = argparse.ArgumentParser()
        parser.add_argument("--only")
        parser.add_argument("--out", type=Path)
        args = parser.parse_args(sys.argv[2:])
        with NightlySuite().isolated_copy() as (nightly, env):
            command = ["node", str(nightly / "negative-controls" / "run.cjs")]
            if args.only is not None:
                command.extend(("--only", args.only))
            if args.out is not None:
                command.extend(("--out", str(args.out.resolve())))
            result = subprocess.run(command, cwd=nightly, env=env, timeout=3600)
        sys.exit(result.returncode)
    unittest.main()
