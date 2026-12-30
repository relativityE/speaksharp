import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

/** Project archived action tags onto the current reviewed exact pins for source parity checks.
 *  All other fields and unknown refs remain unchanged; active source must be compared to this exact projection. */
export function projectReviewedActionPins(value, pins) {
    for (const [tag, pin] of Object.entries(pins)) {
        if (!/^[^@]+@v\d+$/.test(tag) || !/^[^@]+@[0-9a-f]{40}$/.test(pin) || tag.split('@')[0] !== pin.split('@')[0]) {
            throw new Error('invalid reviewed action pin');
        }
    }
    const visit = item => {
        if (Array.isArray(item)) return item.map(visit);
        if (!item || typeof item !== 'object') return item;
        return Object.fromEntries(Object.entries(item).map(([key, child]) => [key,
            key === 'uses' && typeof child === 'string' && Object.hasOwn(pins, child) ? pins[child] : visit(child)]));
    };
    return visit(value);
}

const benchmark = 'tests/STT_BENCHMARKS.json';
const http = 'tests/http/share-feedback-postgrest.http.ts';
const soak = 'tests/soak/README.md';
const vectors = 'tests/evidence/normalization/vectors.input.json';
const normArchive = 'product_release/evidence/retained/workflow-contracts/generate-normalizer-goldens.yml';
const normAction = '.github/actions/generate-normalizer-goldens/action.yml';
const normCarrier = '.github/workflows/stt-evidence.yml';
const normPython = 'scripts/generate-normalizer-goldens.py';
const pinMap = '.github/action-pins.json';
const archives = 'product_release/evidence/retained/workflow-contracts/';
const posthog = archives + 'posthog-gate-b.yml';
const retainedScript = 'product_release/evidence/stt/retained-contracts/posthog-stt-ab-authenticated-user-targeting-proof.mjs';
const stress = archives + 'stress-endurance.yml';
const matrix = '.github/workflows/db-contract-matrix.yml';
const httpConfig = 'tests/http/vitest.http.config.mjs';
const bootstrap = 'scripts/feedback-postgrest-bootstrap.sh';
const soakCommands = Object.freeze({
    'test:stress:backend': 'dotenv -e .env.development -- tsx tests/soak/backend-api-stress-test.ts',
    'test:endurance:browser': 'dotenv -e .env.development -- playwright test --config=playwright.soak.config.ts --project=chromium',
    'test:soak:verify:local': 'dotenv -e .env.development -- tsx tests/soak/verify-users.ts',
});
const exact = Object.freeze({
    [posthog]: '37121868977df6a5393c30cab00e13c198b64bae8da69430ca49d7ea35e6d0ca',
    [retainedScript]: '420583d99f16dca6958ad2987a6810616395cd47553b4b2a1977ebbcb5b0616f',
    [stress]: 'e95a74fa49f65fd5c06b99f3907ec677594b600c3a11712ca2370ae964ba33fe',
    [normArchive]: '00d85282c68178489e498f01069d94be2910b1cb36790ccc23e9c61ba756c215',
});
const deps = Object.freeze({
    [benchmark]: [posthog, retainedScript],
    [http]: [matrix, httpConfig, bootstrap],
    [soak]: [stress, 'package.json', 'product_release/OPERATIONS_AND_SECURITY.md', 'product_release/QUALITY.md',
        'tests/soak/backend-api-stress-test.ts', 'tests/soak/verify-users.ts', 'playwright.soak.config.ts'],
    [vectors]: [normArchive, normAction, normCarrier, normPython, pinMap],
});
const helper = 'scripts/lib/workflowConsolidationSourceEvidence.mjs';
export const WORKFLOW_CONSOLIDATION_INPUTS = Object.freeze(Object.keys(deps));
export function workflowConsolidationInputs(file) {
    return Object.hasOwn(deps, file) ? [helper, ...deps[file]] : [];
}
const hash = source => createHash('sha256').update(source).digest('hex');
const needs = (condition, message) => {
    if (!condition) throw Error(message);
};
const unique = (source, fragment) => source.split(fragment).length === 2;
const lexical = (ts, source) => {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source);
    const found = [];
    for (let item = scanner.scan(); item !== ts.SyntaxKind.EndOfFileToken; item = scanner.scan()) {
        found.push([item, scanner.getTokenText()]);
    }
    return hash(JSON.stringify(found));
};
function check(root, file, source, read) {
    const req = createRequire(path.join(root, 'package.json'));
    for (const dependency of deps[file]) {
        const bytes = read(dependency);
        if (exact[dependency]) needs(hash(bytes) === exact[dependency], 'retained evidence bytes changed');
    }
    if (file === benchmark) {
        const doc = JSON.parse(source);
        const observed = doc?.engines?.Private?.v4?.reproducible_evidence?.gateb_posthog;
        needs(observed?.source === posthog + ' + ' + retainedScript, 'benchmark route does not identify both retained inputs');
        delete observed.source;
        needs(hash(JSON.stringify(doc)) === '31308609cc779956468aff6fc49900720ef5ae66e6bcc0d1154ad69516511eec',
            'benchmark measurements or context changed');
    } else if (file === http) {
        const ts = req('typescript');
        needs(lexical(ts, source) === 'e2b2278b939ca97038715dd87c7fdb751df1f577a7e61557f4339e97bdad7a93',
            'HTTP executable tokens changed');
        const header = source.match(/^\/\*\*[\s\S]*?\*\//)?.[0] ?? '';
        needs(unique(header, 'Run by ' + matrix + '.') && !header.includes('feedback-postgrest-proof.yml'),
            'HTTP header must identify its real workflow carrier');
        const wf = req('yaml').parse(read(matrix));
        const job = wf?.jobs?.feedback_postgrest;
        const steps = job?.steps ?? [];
        const matches = steps.filter(step => step.name === 'Share Feedback PostgREST proof (real service + installed postgrest-js)');
        needs(matches.length === 1 && !job.environment && !job['continue-on-error'] && !matches[0]['continue-on-error']
            && job.needs === 'scope' && job.if?.includes("inputs.suite == 'feedback_postgrest'")
            && JSON.stringify(job.strategy?.matrix?.pg) === '["16","17"]'
            && job.services?.postgres?.image?.startsWith('postgres:')
            && matches[0].env?.FEEDBACK_PGRST_URL === 'http://127.0.0.1:3999'
            && matches[0].run?.includes('set -o pipefail')
            && matches[0].run?.includes('pnpm exec vitest run --config ' + httpConfig)
            && steps.some(step => step.run?.includes('bash ' + bootstrap))
            && read(httpConfig).includes("include: ['tests/http/**/*.http.ts']"),
        'HTTP source is not bound to the two disposable PostgREST jobs');
    } else if (file === vectors) {
        const document = JSON.parse(source);
        needs(typeof document.note === 'string' && unique(document.note, normAction)
            && document.note.includes('OFFICIAL openai/whisper EnglishTextNormalizer at a pinned commit')
            && !document.note.includes('.github/workflows/generate-normalizer-goldens.yml'),
        'normalizer vector provenance does not point to its exact active producer');
        delete document.note;
        needs(hash(JSON.stringify(document)) === '70614a45dc23e38d3936016537028d7b6b2aebeb0e4caaeea92811f1f890f89f',
            'normalizer input vectors changed');
        const yaml = req('yaml');
        const old = yaml.parse(read(normArchive));
        const carrier = yaml.parse(read(normCarrier));
        const action = yaml.parse(read(normAction));
        const expectedPaths = old.on.push.paths.map(file => file === '.github/workflows/generate-normalizer-goldens.yml'
            ? normAction : file);
        const normalizerJob = carrier.jobs?.generate;
        const protectedNames = ['scope', 'corpus-lane', 'private-v2-production-worker'];
        needs(JSON.stringify(carrier.on.push.paths) === JSON.stringify(expectedPaths)
            && JSON.stringify(carrier.permissions) === '{"contents":"read"}'
            && normalizerJob?.if?.includes("github.event_name == 'push'")
            && normalizerJob?.if?.includes("inputs.suite == 'normalize'")
            && normalizerJob?.steps.some(step => step.uses === './.github/actions/generate-normalizer-goldens')
            && protectedNames.every(name => carrier.jobs[name]?.if?.includes("inputs.suite != 'normalize'"))
            && action.runs?.using === 'composite'
            && action.runs.steps.some(step => step.with?.repository === 'openai/whisper')
            && JSON.stringify(action.runs.steps.at(-1)) === JSON.stringify(projectReviewedActionPins(old.jobs.generate.steps.at(-1), JSON.parse(read(pinMap))))
            && read(normPython).includes(normAction)
            && !/secrets[.]/.test(read(normCarrier) + read(normAction)),
        'normalizer is not bound to the credentialless exact-path producer');
    } else {
        const printable = source.replace(/<!--[\s\S]*?-->/g, '').replace(/^\x60{3}[\s\S]*?^\x60{3}/gm, '');
        needs(unique(printable, 'Historical workflow:[stress-endurance.yml](../../' + stress + ') (no hosted dispatch).')
            && !printable.includes('Active workflow:')
            && unique(printable, 'They are not offline-only:')
            && unique(printable, 'any account writes require separate authority'),
        'soak runbook must distinguish historical workflow and separately authorized commands');
        const registered = JSON.parse(read('package.json')).scripts;
        for (const [name, command] of Object.entries(soakCommands)) {
            needs(unique(printable, 'pnpm ' + name) && registered[name] === command, 'soak command is missing or changed');
        }
    }
}
export function inspectWorkflowConsolidationInput(root, file, source, read) {
    needs(Object.hasOwn(deps, file), 'unknown workflow consolidation source input');
    check(root, file, source, read);
    let cases;
    if (file === benchmark) {
        cases = [[source.replace(retainedScript, 'unregistered-source.mjs'), null],
            [source.replace('"sessions_saved": true', '"sessions_saved": false'), null],
            [source, posthog]];
    } else if (file === http) {
        cases = [[source.replace(matrix, '.github/workflows/feedback-postgrest-proof.yml'), null],
            [source + '\nexport {};\n', null], [source, httpConfig], [source, matrix]];
    } else if (file === vectors) {
        const changed = JSON.parse(source);
        changed.vectorSetVersion = 'invalid-version';
        cases = [[source.replace(normAction, 'unbound-normalizer-action.yml'), null],
            [JSON.stringify(changed), null], [source, normArchive], [source, normCarrier]];
    } else {
        cases = [[source.replace('Historical workflow:', 'Active workflow:'), null],
            [source.replace('They are not offline-only:', ''), null], [source, 'package.json'], [source, stress]];
    }
    for (const [mutant, artifact] of cases) {
        let rejected = false;
        try {
            check(root, file, mutant, target => target === artifact
                ? (target === matrix ? read(target).replace('FEEDBACK_PGRST_URL: http://127.0.0.1:3999', 'FEEDBACK_PGRST_URL: unavailable') : '{}')
                : read(target));
        } catch { rejected = true; }
        needs(rejected, 'workflow consolidation source fault escaped');
    }
    return { file, sha256: hash(source), kind: 'workflow-consolidation-source-contract',
        checks: cases.length, detectedFaults: cases.length, liveExecution: 'NOT RUN' };
}
