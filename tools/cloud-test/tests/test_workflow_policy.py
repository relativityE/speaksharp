"""Policy tests for the selected diagnostics Cloud mode: manual only, secret-free, read-only, no Environment, bounded, evidence always captured."""
import json
import os
import re
import unittest

from _fixtures import REPO, ROOT, J

YML = os.environ.get("CLOUD_TEST_YML") or os.path.join(ROOT, "tests", "fixtures", "cloud-test.yml")
FIXTURE_YML = os.path.join(ROOT, "tests", "fixtures", "cloud-test.yml")
ALLOWED_ACTIONS = ("actions/checkout@", "actions/setup-python@", "actions/setup-node@", "actions/upload-artifact@")


READ_ONLY_MODES = {"control-plane": "inputs.mode != 'egress-diagnostic'",
                   "egress-diagnostic": "inputs.mode == 'egress-diagnostic'"}
NON_CLOUD_GUARD = re.compile(r"^\$\{\{ inputs\.check == '([a-z0-9-]+)' && github\.ref == 'refs/heads/main' \}\}$")


def project_cloud_control_plane(doc):
    """Return standalone-shaped policy input only after checking the whole carrier's dispatch boundary."""
    if not isinstance(doc, dict) or doc.get('name') != 'Read-only diagnostics':
        raise ValueError('cloud control plane needs the known diagnostic carrier')
    if set(doc) != {'name', 'on' if 'on' in doc else True, 'permissions', 'concurrency', 'jobs'}:
        raise ValueError('unexpected workflow-level scope')
    trigger = doc.get('on', doc.get(True))
    if list(trigger) != ['workflow_dispatch'] or doc.get('permissions') != {'contents': 'read'}:
        raise ValueError('offline control plane requires read-only manual dispatch')
    conc = doc['concurrency']
    expected_group = "${{ inputs.check == 'cloud-test-offline' && 'cloud-test-control-plane' || format('diagnostics-{0}', inputs.check) }}"
    if conc != {'group': expected_group, 'cancel-in-progress': False}:
        raise ValueError('offline control plane lost exclusive serialization')
    inputs = trigger['workflow_dispatch']['inputs']
    check = inputs['check']
    if (check['required'] is not True or check['type'] != 'choice'
            or check.get('default') == 'cloud-test-offline'
            or check['options'].count('cloud-test-offline') != 1):
        raise ValueError('offline control plane must be deliberate')
    jobs = doc['jobs']
    if jobs['verify-selection']['if'] != "${{ inputs.check != 'cloud-test-offline' }}":
        raise ValueError('non-cloud selector admitted an offline Cloud request')
    unrelated = set(check['options']) - {'cloud-test-offline'}
    actual_unrelated = set()
    projection = {}
    for id_, job in jobs.items():
        if id_ == 'verify-selection':
            continue
        if id_ not in READ_ONLY_MODES:
            match = NON_CLOUD_GUARD.fullmatch(job.get('if', ''))
            if not match or match[1] != id_ or id_ not in unrelated:
                raise ValueError('credentialed or unknown job could enter offline Cloud')
            actual_unrelated.add(id_)
            continue
        expected_guard = "${{ inputs.check == 'cloud-test-offline' && " + READ_ONLY_MODES[id_] + " }}"
        if job.get('if') != expected_guard or any(k in job for k in ('permissions','needs','environment','secrets','uses')):
            raise ValueError('offline Cloud job has unexpected routing or inherited authority')
        projection[id_] = {**job, 'if': READ_ONLY_MODES[id_]}
    if set(projection) != set(READ_ONLY_MODES) or actual_unrelated != unrelated:
        raise ValueError('carrier jobs do not match the declared exclusive modes')
    return {'name': 'Cloud Test control plane (manual, secret-free)', 'on': {'workflow_dispatch': {'inputs': {
        k: inputs[k] for k in ('run_request','mode','latest_label')
    }}}, 'permissions': doc['permissions'], 'concurrency': {
        'group': 'cloud-test-control-plane', 'cancel-in-progress': False
    }, 'jobs': projection}

def read_policy_text(text, *, require_carrier=False):
    import yaml
    doc = yaml.safe_load(text)
    if doc.get("name") == "Read-only diagnostics" or require_carrier:
        # Only the verified selected branch is checked for egress credentials by the historic Cloud policy.
        # The identity collector still hashes the entire raw file, not this projection.
        doc = project_cloud_control_plane(doc)
        text = yaml.safe_dump(doc, sort_keys=False)
    return doc, text


class WorkflowPolicy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(YML, encoding="utf-8") as f:
            cls.doc, cls.text = read_policy_text(f.read())
        cls.cfg = J("config", "test-config.v1.json")
        cls.job = cls.doc["jobs"]["control-plane"]

    def steps(self):
        return self.job["steps"]

    def named(self, prefix):
        return [s for s in self.steps() if s.get("name", "").startswith(prefix)]

    def test_only_manual_dispatch_trigger(self):
        on = self.doc.get("on", self.doc.get(True))
        self.assertEqual(list(on.keys()), ["workflow_dispatch"])

    def test_preserved_workflow_fixture_retains_the_secret_free_manual_control_plane(self):
        """The registered fixture is itself consumed even when CI binds the current workflow through CLOUD_TEST_YML."""
        import yaml
        with open(FIXTURE_YML, encoding="utf-8") as f:
            text = f.read()
        doc = yaml.safe_load(text)
        trigger = doc.get("on", doc.get(True))
        self.assertEqual(list(trigger.keys()), ["workflow_dispatch"])
        self.assertEqual(doc["permissions"], {"contents": "read"})
        self.assertNotIn("environment", doc["jobs"]["control-plane"])
        for needle in ("secrets.", "secrets:", "vars.", "GITHUB_TOKEN", "id-token", "inherit"):
            self.assertNotIn(needle, text, needle)

    def test_default_mode_is_the_preflight_that_spends_nothing(self):
        inp = self.doc.get("on", self.doc.get(True))["workflow_dispatch"]["inputs"]
        self.assertEqual(inp["mode"]["default"], "preflight")
        self.assertIn(inp["mode"]["options"], (["preflight", "report"], ["preflight", "report", "egress-diagnostic"]))
        self.assertEqual(inp["latest_label"]["default"], "")
        self.assertNotIn("execute", json.dumps(inp))

    def test_there_is_exactly_one_job_per_dispatch_and_none_has_an_execute_path(self):
        jobs = list(self.doc["jobs"])
        self.assertIn(jobs, (["control-plane"], ["control-plane", "egress-diagnostic"]))
        if len(jobs) == 2:   # mutually exclusive by mode: one dispatch runs exactly one job, so the runner budget is the control plane's
            self.assertEqual(self.job["if"], "inputs.mode != 'egress-diagnostic'")
            self.assertEqual(self.doc["jobs"]["egress-diagnostic"]["if"], "inputs.mode == 'egress-diagnostic'")
            self.assertLessEqual(self.doc["jobs"]["egress-diagnostic"]["timeout-minutes"], self.job["timeout-minutes"])
        for job in self.doc["jobs"].values():
            self.assertFalse([x for x in job["steps"] if "execute_run" in json.dumps(x)])

    def test_no_secret_no_variable_no_environment_no_token(self):
        for needle in ("secrets.", "secrets:", "vars.", "environment:", "GITHUB_TOKEN", "id-token", "inherit"):
            self.assertNotIn(needle, self.text, needle)

    def test_permissions_are_read_only(self):
        self.assertEqual(self.doc["permissions"], {"contents": "read"})
        self.assertNotIn("permissions", self.job)

    def test_runtime_is_bounded_by_the_configured_github_budget(self):
        self.assertEqual(self.job["timeout-minutes"], self.cfg["githubActions"]["maxRunnerMinutes"])
        self.assertEqual(self.doc["concurrency"]["cancel-in-progress"], False)

    def test_only_first_party_actions_and_a_pinned_python_dependency(self):
        for s in self.steps():
            if "uses" in s:
                self.assertTrue(s["uses"].startswith(ALLOWED_ACTIONS), s["uses"])
        pip = [s for s in self.steps() if "pip install" in s.get("run", "")]
        self.assertTrue(pip)
        for s in pip:
            self.assertRegex(s["run"], r"pyyaml==\d+\.\d+\.\d+")

    def test_checkout_has_full_history_and_does_not_persist_credentials(self):
        co = [s for s in self.steps() if str(s.get("uses", "")).startswith("actions/checkout")][0]
        self.assertEqual(co["with"], {"fetch-depth": 0, "persist-credentials": False})

    def test_inputs_are_never_interpolated_into_scripts(self):
        for s in self.steps():
            if "run" in s:
                self.assertNotIn("${{ inputs.", s["run"], s.get("name"))

    def test_the_pipeline_runs_secret_free_and_the_attestation_is_asserted_after_it(self):
        names = [s.get("name", "") for s in self.steps()]
        pl = next(i for i, n in enumerate(names) if n.startswith("Control-plane pipeline"))
        at = next(i for i, n in enumerate(names) if n.startswith("Assert the attestation"))
        self.assertLess(pl, at)
        self.assertIn("--require-secret-free", self.steps()[pl]["run"])
        self.assertIn('secretFree"] is True', self.steps()[at]["run"])
        self.assertIn('networkAttempts"] == 0', self.steps()[at]["run"])

    def test_offline_checks_require_the_integration_prerequisites(self):
        self.assertEqual(self.named("Offline checks")[0]["env"]["CT_REQUIRE_INTEGRATION"], "1")

    def test_the_browser_pin_is_verified_before_the_checks_and_failures_are_not_ignored(self):
        names = [s.get("name", "") for s in self.steps()]
        # Located by what it runs, not its name: the preserved fixture installs, the current workflow only verifies a preinstalled browser.
        pin = next(i for i, s in enumerate(self.steps()) if "scripts/install_browser.py" in s.get("run", ""))
        self.assertLess(pin, next(i for i, n in enumerate(names) if n.startswith("Offline checks")))
        for s in self.steps():
            self.assertNotIn("|| true", s.get("run", ""))
            self.assertNotIn("continue-on-error", s)
        self.assertNotIn("continue-on-error", json.dumps(self.job))

    def test_the_harness_is_verified_before_the_checks(self):
        names = [s.get("name", "") for s in self.steps()]
        self.assertLess(next(i for i, n in enumerate(names) if n.startswith("Verify the vendored reviewed harness")), next(i for i, n in enumerate(names) if n.startswith("Offline checks")))

    def test_evidence_is_uploaded_even_after_failure_with_the_configured_retention(self):
        ups = [s for s in self.steps() if str(s.get("uses", "")).startswith("actions/upload-artifact")]
        self.assertEqual(len(ups), 1)
        self.assertEqual(ups[0]["if"], "always()")
        self.assertEqual(ups[0]["with"]["retention-days"], self.cfg["artifacts"]["evidenceRetentionDays"])
        paths = ups[0]["with"]["path"]
        for bad in ("/cfg/", "plan-env", "private", ".env", "credentials"):
            self.assertNotIn(bad, paths)

    def test_no_shell_tracing_or_environment_dumps(self):
        self.assertNotRegex(self.text, r"set -[a-z]*x")
        self.assertNotRegex(self.text, r"\n\s*(env|printenv)\s*(\||$)")

    def test_the_model_evaluation_project_is_not_touched(self):
        for needle in ("model-downselection", "private-model-smoke", "gemini-model-currency", "comparison_cell", "comparison-authorization", "gh workflow run", "workflow_run"):
            self.assertNotIn(needle, self.text, needle)



class EgressDiagnosticMode(unittest.TestCase):
    """the smallest diagnostic-only mode in the CURRENT cloud-test.yml (not the preserved fixture): skip the control plane,
    check out the dispatched ref without persisted credentials, run only the no-network egress preflight, retain its closed receipt one day,
    stop. No secret, variable, reservation, sysctl, browser, install or product request."""
    @classmethod
    def setUpClass(cls):
        import yaml
        with open(os.path.join(REPO, ".github", "workflows", "diagnostics.yml"), encoding="utf-8") as f:
            cls.doc, cls.text = read_policy_text(f.read(), require_carrier=True)
        cls.job = cls.doc["jobs"]["egress-diagnostic"]
        with open(os.path.join(REPO, ".github", "workflows", "cloud-test-live.yml"), encoding="utf-8") as f:
            cls.live = yaml.safe_load(f.read())

    def test_the_mode_runs_only_the_diagnostic_job(self):
        self.assertIn("egress-diagnostic", self.doc.get("on", self.doc.get(True))["workflow_dispatch"]["inputs"]["mode"]["options"])
        self.assertEqual(self.doc["jobs"]["control-plane"]["if"], "inputs.mode != 'egress-diagnostic'")
        self.assertEqual(self.job["if"], "inputs.mode == 'egress-diagnostic'")
        self.assertNotIn("needs", self.job)

    def test_it_is_exactly_the_live_jobs_preflight_on_the_live_runner_image_and_nothing_else(self):
        live = self.live["jobs"]["live"]
        self.assertEqual(self.job["runs-on"], live["runs-on"])
        steps = self.job["steps"]
        self.assertEqual([s.get("name") or s.get("uses") for s in steps],
                         ["actions/checkout@v6", "Refuse report-only inputs", "Egress readiness preflight (no network; closed receipt)",
                          "Retain the egress readiness receipt (1 day)"])
        self.assertEqual(steps[0].get("with"), {"persist-credentials": False})
        live_pre = next(s for s in live["steps"] if s.get("name") == "Egress readiness preflight (no network; closed receipt)")
        self.assertEqual(steps[2]["run"], live_pre["run"])
        up = steps[3]
        self.assertEqual((up["if"], up["with"]["retention-days"], up["with"]["if-no-files-found"], up["with"]["path"]),
                         ("always()", 1, "error", "${{ runner.temp }}/egress-preflight.json"))
        self.assertLessEqual(self.job["timeout-minutes"], 5)

    def test_no_credential_reservation_sysctl_browser_install_or_product_request(self):
        block = json.dumps(self.job)
        for needle in ("secrets.", "vars.", "GITHUB_TOKEN", "environment", "permissions", "sudo", "sysctl", "unshare", "npm", "pip install", "install_browser",
                       "execute_run", "reservation", "manual_reservation", "curl", "wget", "gh api", "setup-node", "setup-python"):
            self.assertNotIn(needle, block, needle)
        self.assertEqual(self.doc["permissions"], {"contents": "read"})


if __name__ == "__main__":
    unittest.main()
