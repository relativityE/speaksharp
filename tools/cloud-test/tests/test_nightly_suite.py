"""Nightly AHT suite (tools/cloud-test/nightly): its node:test files run inside the package unit tests.

The suite's verdict, budget, limit and oracle code is plain CommonJS beside the harness. This test runs its node:test
files and requires every one of them to pass, with none skipped, so a change to the nightly code is checked by the
same offline run as the rest of the package. The negative controls (nightly/negative-controls/run.cjs) rewrite files
and run in the same kind of disposable copy as the candidate tests.
"""
from contextlib import contextmanager
import hashlib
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
# only that file and parallel PRs stop colliding on one shared total. The pinned copied-in fixtures declare theirs here.
COUNT_VALUE = re.compile(r"[1-9][0-9]*\n")
COUNTS_DIR = NIGHTLY / "test-counts"
COUNT_REPORTER = ROOT / "tests" / "nightly_test_counts.mjs"
REPO = ROOT.parents[1]
OFFLINE_PATCH = ROOT / "tests" / "fixtures" / "j4a-offline-packet.patch.fixture"
OFFLINE_PATCH_SHA256 = "c303fd09075e7241d5eba1ee5388bc458db2c87647d66a82df57b0e1a80df006"
# The code manifest the retained aggregate is bound to. #1996 resealed the packet without re-pinning the aggregate; the four
# historical components and their root are unchanged (manifest-only re-pin, offline regeneration report reviewed by the PM).
# R3 (#2176) resealed the packet for the Coach’s note heading, then (#2187) for the saved-action repeat target; the same
# manifest-only re-pin follows each.
HISTORICAL_CODE_SHA256 = "675185919a59955e2251a4706368c6132bf19b0a08be21d0a345f00ece432179"
# The active packet the candidate patch is rebased on (config harness.expectedCodeManifestSha256).
ACTIVE_CODE_SHA256 = "675185919a59955e2251a4706368c6132bf19b0a08be21d0a345f00ece432179"
CANDIDATE_CODE_SHA256 = "2d3773c8dfc6426b12b4a649f61b191a64974ddc0ca5daa8937f71634669fec6"


def code_hash(cloud_test):
    return hashlib.sha256((cloud_test / "harness" / "bundle" / "CODE.sha256").read_bytes()).hexdigest()

# Bind the reviewed inputs the Node wrapper passes to child processes. The
# non-Linux preload is checked as bytes on Linux, not counted as a Linux run.
REVIEWED_J4A_FIXTURE_SHA256 = {
    "j4a-entry-child.cjs": "d20d7880c299434df21aefc00c32969616e2e1465a1b9df3bc31099e81aef5b0",
    "j4a-guarded-child.cjs": "01d77d88a08c77a7e7050edc0ac09684acb3d1c63250aad631f024f6d79da903",
    "j4a-retry-child.cjs": "86d9db8b28dc8eca151cb2bc4741ac1858f61f4bb2b0faa61217a90c618bb3a0",
    "j4a-supervised-child.cjs": "c4a23e8fe983ac06955eab8d8f81e05ba1f3759c554b5215459f6b936b756199",
    "j4a-writer-proof.cjs": "4828c7adfcb1dc017ef8b18366715aaca130261f24607c6db85ddec8995419b4",
    "no-proc-shim.cjs": "333e0f5b99ab4472a3cc95d54a73a9a20099dddc168a7b8e255b9b856166accf",
}


# Candidate-only test sources must never run against the historical packet.
REVIEWED_OFFLINE_TEST_SHA256 = {
    "j4a-guarded-owner.test.cjs.fixture": "d4d4c73eeff7b9a2e1e43195ecdf71f27ff933c1235cd3be56d709709847f131",
    "j4a-nightly-entry.test.cjs.fixture": "6c8e893a84c923c72fd7057178e3996abd3e971f0106c2225e2429ea67ec3c44",
    "j4a-save-journal-guard.test.cjs.fixture": "67dfc92ef2674b01ee2a58604671de5b6fbc5be30d2182bd3f0237dd11288c02",
    "j4a-save-retry.test.cjs.fixture": "1beeaf9a8a3b1ee8bd6df9d683843066c3009eef51568f357a59d47ce8016759",
    "j4a-supervised-adapter.test.cjs.fixture": "6009e95031e30fc9d6f434e05074e4dd94d7cebb4cb55dff3fff5d8751151d0e",
    "j4a-supervised-entrypoint.test.cjs.fixture": "64a018b508377be9faa4843134d23dc42935c5b66b42a3c2c003a13780627ef8",
    "j4a-supervisor-termination.test.cjs.fixture": "4e96f432f4a5a1c217851b693df89456a5c8f8faba31be0a71d197b1cdc597c7",
}

# Every nightly test file run in the isolated candidate, named (the 7 pinned copied fixtures included). Deleting a test
# file and its count file must also remove it here, in review.
NIGHTLY_TEST_FILES = (
    "admin-transport.test.cjs",
    "approved-admin-origin.test.cjs",
    "cleanup-attempts.test.cjs",
    "account-lookup.test.cjs",
    "account-reservation.test.cjs",
    "adapter-revalidation.test.cjs",
    "additional-nightly-admission.test.cjs",
    "billing-sandbox-receipt.test.cjs",
    "billing.test.cjs",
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
    "j4a-bridge.test.cjs",
    "j4a-coaching-observation.test.cjs",
    "j4a-guarded-owner.test.cjs",
    "j4a-guarded-step.test.cjs",
    "j4a-nightly-entry.test.cjs",
    "j4a-parent-teardown.test.cjs",
    "j4a-reply-binding.test.cjs",
    "j4a-save-journal-guard.test.cjs",
    "j4a-save-retry.test.cjs",
    "j4a-save-witness.test.cjs",
    "j4a-supervised-adapter.test.cjs",
    "j4a-supervised-binding.test.cjs",
    "j4a-supervised-channel.test.cjs",
    "j4a-supervised-entrypoint.test.cjs",
    "j4a-supervisor-termination.test.cjs",
    "j4a-writer-evidence.test.cjs",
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
    "run-budget.test.cjs",
    "run-owned-browser.test.cjs",
    "runner-bridge.test.cjs",
    "same-run-ordinary-child.test.cjs",
    "sandbox-start-recovery.test.cjs",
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


REVIEWED_OFFLINE_TEST_COUNTS = {
    "j4a-guarded-owner.test.cjs.fixture": 8,
    "j4a-nightly-entry.test.cjs.fixture": 10,
    "j4a-save-journal-guard.test.cjs.fixture": 7,
    "j4a-save-retry.test.cjs.fixture": 9,
    "j4a-supervised-adapter.test.cjs.fixture": 3,
    "j4a-supervised-entrypoint.test.cjs.fixture": 8,
    "j4a-supervisor-termination.test.cjs.fixture": 6,
}


def declared_test_counts(nightly, counts_dir=COUNTS_DIR):
    """Every listed test file the run must report, with its declared leaf-test count. Any gap is an error."""
    declared, problems = {}, []
    present = sorted(path.name for path in (nightly / "tests").glob("*.test.cjs"))
    problems.extend(f"{name}: listed in NIGHTLY_TEST_FILES but missing" for name in sorted(set(NIGHTLY_TEST_FILES) - set(present)))
    problems.extend(f"{name}: present but not listed in NIGHTLY_TEST_FILES" for name in sorted(set(present) - set(NIGHTLY_TEST_FILES)))
    expected_counts = {name[:-len(".test.cjs")] + ".count" for name in NIGHTLY_TEST_FILES
                       if name + ".fixture" not in REVIEWED_OFFLINE_TEST_COUNTS}
    found_counts = {path.name for path in counts_dir.iterdir()} if counts_dir.is_dir() else set()
    problems.extend(f"{name}: count file without a listed test file" for name in sorted(found_counts - expected_counts))
    for name in present:
        fixture = name + ".fixture"
        if fixture in REVIEWED_OFFLINE_TEST_COUNTS:
            declared[name] = REVIEWED_OFFLINE_TEST_COUNTS[fixture]
            continue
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
    def test_exact_j4a_fixture_bytes(self):
        for name, expected in REVIEWED_J4A_FIXTURE_SHA256.items():
            fixture = NIGHTLY / "tests" / "fixtures" / name
            with self.subTest(name=name):
                self.assertFalse(fixture.is_symlink())
                self.assertEqual(hashlib.sha256(fixture.read_bytes()).hexdigest(), expected)

    def test_active_request_and_retained_receiver_agree_without_the_candidate(self):
        config = json.loads((ROOT / "config" / "test-config.v1.json").read_bytes())
        raw = (ROOT / "config" / "aggregate" / "manifest.json").read_bytes()
        retained = json.loads(raw)
        self.assertEqual(hashlib.sha256(raw).hexdigest(), config["aggregateReceiver"]["manifestSha256"])
        self.assertEqual(retained["workflowVersion"], config["workflowVersion"])
        self.assertEqual(retained["codeManifestSha256"], HISTORICAL_CODE_SHA256)
        self.assertEqual(config["harness"]["expectedCodeManifestSha256"], code_hash(ROOT))
        self.assertEqual(code_hash(ROOT), HISTORICAL_CODE_SHA256)

    @contextmanager
    def isolated_candidate(self):
        self.assertEqual(code_hash(ROOT), ACTIVE_CODE_SHA256)
        self.assertFalse(OFFLINE_PATCH.is_symlink())
        patch = OFFLINE_PATCH.read_bytes()
        self.assertEqual(hashlib.sha256(patch).hexdigest(), OFFLINE_PATCH_SHA256)
        # Keep the retained packet and request validator on their original
        # contract. Exercise the candidate only in a private disposable copy.
        env = {"PATH": os.environ.get("PATH", ""), "NODE_OPTIONS": "", "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_CONFIG_GLOBAL": os.devnull}
        with tempfile.TemporaryDirectory(prefix="nightly-offline-packet-") as scratch:
            top = Path(scratch).resolve()
            candidate = top / "tools" / "cloud-test"
            shutil.copytree(ROOT, candidate, ignore=shutil.ignore_patterns("__pycache__", "node_modules"))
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
            applied = subprocess.run(["git", "apply", "--whitespace=nowarn", "-"], input=patch,
                                     capture_output=True, cwd=top, env=env, timeout=30)
            self.assertEqual(applied.returncode, 0, applied.stderr.decode(errors="replace"))
            self.assertEqual(code_hash(candidate), CANDIDATE_CODE_SHA256)
            checked = subprocess.run(
                [sys.executable, "-I", str(candidate / "scripts" / "verify_harness.py"),
                 "--config", str(candidate / "config" / "test-config.v1.json"), "--root", str(top)],
                capture_output=True, text=True, env=env, timeout=30)
            self.assertEqual(checked.returncode, 0, checked.stdout + checked.stderr)
            nightly = candidate / "nightly"
            for name, expected in REVIEWED_OFFLINE_TEST_SHA256.items():
                fixture = candidate / "tests" / "fixtures" / "nightly" / name
                self.assertFalse(fixture.is_symlink())
                self.assertEqual(hashlib.sha256(fixture.read_bytes()).hexdigest(), expected)
                executable = nightly / "tests" / Path(name).stem
                self.assertFalse(executable.exists())
                shutil.copyfile(fixture, executable)
            yield nightly, env
        self.assertEqual(code_hash(ROOT), ACTIVE_CODE_SHA256)

    def test_every_nightly_node_test_passes_and_none_is_skipped(self):
        self.assertEqual(sorted(REVIEWED_OFFLINE_TEST_COUNTS), sorted(REVIEWED_OFFLINE_TEST_SHA256))
        with self.isolated_candidate() as (nightly, env):
            files = sorted(str(p) for p in (nightly / "tests").glob("*.test.cjs"))
            self.assertTrue(files, "no nightly test files found")
            # Read the checked-in counts and reporter bytes themselves (the offline patch never touches either), so a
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

    def test_candidate_journal_breaks_fail_and_recover_in_the_isolated_packet(self):
        with self.isolated_candidate() as (nightly, env):
            for control in ("P31-j4a-admission-without-journal", "P31-j4a-hooks-without-journal"):
                with self.subTest(control=control):
                    result = subprocess.run(
                        ["node", str(nightly / "negative-controls" / "run.cjs"), "--only", control],
                        capture_output=True, text=True, cwd=nightly, env=env, timeout=60)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    self.assertEqual(result.stdout.strip(), f"{control}: break FAIL, restored PASS -> PROVEN")

    def test_every_nightly_module_is_covered_by_a_test_file(self):
        modules = sorted(p.relative_to(NIGHTLY).as_posix() for p in NIGHTLY.rglob("*.cjs")
                         if "tests" not in p.relative_to(NIGHTLY).parts and "negative-controls" not in p.relative_to(NIGHTLY).parts)
        sources = list((NIGHTLY / "tests").glob("*.test.cjs"))
        sources += [ROOT / "tests" / "fixtures" / "nightly" / name for name in REVIEWED_OFFLINE_TEST_SHA256]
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
        with NightlySuite().isolated_candidate() as (nightly, env):
            command = ["node", str(nightly / "negative-controls" / "run.cjs")]
            if args.only is not None:
                command.extend(("--only", args.only))
            if args.out is not None:
                command.extend(("--out", str(args.out.resolve())))
            result = subprocess.run(command, cwd=nightly, env=env, timeout=3600)
        sys.exit(result.returncode)
    unittest.main()
