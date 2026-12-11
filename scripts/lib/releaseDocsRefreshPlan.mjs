// Plan a release-doc refresh for verified main evidence. Pure: no files, PRs, refs or release state are changed.
import { RELEASE_RECORDS_DIR, validateReleaseRecordFile } from './releaseRecordFile.mjs';
import { provenanceProblems } from '../save-release-record.mjs';

const STATUS = 'product_release/RELEASE_STATUS.md';
const ROADMAP = 'product_release/ROADMAP.md';
const REFRESH_AT = 3;
const SHA = /^(?!0{40}$)[0-9a-f]{40}$/;
const mismatch = (what) => { throw new Error(`Unexpected ${what}; refusing to rewrite the release docs`); };
function replaceOne(input, pattern, change, what) {
    const matches = [...input.matchAll(new RegExp(pattern.source, pattern.flags + 'g'))];
    if (matches.length !== 1) mismatch(what);
    return input.replace(pattern, change);
}
const blockPattern = /^<!-- CURRENCY-BLOCK\n[\s\S]*?^-->/m;
const historicalHeading = /^## 19 October 2026 bounded source\/coordination addendum \(historical\)$/m;
export function readBaseline(markdown) {
    const boundary = historicalHeading.exec(markdown)?.index;
    if (boundary !== undefined) markdown = markdown.slice(0, boundary);
    let sha;
    replaceOne(markdown, blockPattern, (block) => replaceOne(block, /^baseline: ([0-9a-f]{40})$/m, (_, value) => {
        sha = value;
        return _;
    }, 'currency baseline'), 'currency block');
    if (!SHA.test(sha)) mismatch('currency baseline');
    return sha;
}

export function planReleaseDocsRefresh({
    releaseStatus, roadmap, mainSha, recordText, recordRun, ciRun, history, existingRecordText,
}) {
    // The canonical status file retains older currency blocks in a historical appendix.
    const historyStart = historicalHeading.exec(releaseStatus)?.index;
    const currentStatus = historyStart === undefined ? releaseStatus : releaseStatus.slice(0, historyStart);
    const historicStatus = historyStart === undefined ? '' : releaseStatus.slice(historyStart);
    const baseline = readBaseline(currentStatus);
    if (readBaseline(roadmap) !== baseline) mismatch('paired currency baselines');
    // Trusted wrapper must obtain this by reading checked-out main and its ancestry, not from the triggering payload.
    if (!SHA.test(mainSha) || history?.baseline !== baseline || history?.head !== mainSha
        || history?.isAncestor !== true || !Number.isSafeInteger(history.distance) || history.distance < 0
        || (history.distance === 0) !== (baseline === mainSha)) mismatch('current main ancestry');
    if (history.distance < REFRESH_AT) return { state: 'NOOP', reason: 'below_refresh_threshold', edits: {} };

    const validated = validateReleaseRecordFile(recordText);
    if (!validated.ok || validated.version !== 'v2') mismatch('candidate record schema');
    const { record } = JSON.parse(recordText);
    if (record.state !== 'CANDIDATE' || record.operation !== 'frontend' || record.releaseSha !== mainSha) mismatch('exact-main candidate identity');
    if (recordRun?.conclusion !== 'success' || provenanceProblems(record, recordRun, ciRun).length) mismatch('release record provenance');
    if (existingRecordText !== undefined && existingRecordText !== recordText) mismatch('immutable record collision');

    const oldShort = baseline.slice(0, 8);
    const nextShort = mainSha.slice(0, 8);
    const date = record.observedAt.slice(0, 10);
    const savedLink = `[saved candidate record](./release-records/${validated.fileName})`;
    const ciLink = `[Main CI](https://github.com/relativityE/speaksharp/actions/runs/${record.ci.runId}/attempts/${record.ci.attempt})`;
    const editBlock = (markdown) => replaceOne(markdown, blockPattern, (block) => {
        let next = replaceOne(block, /^baseline: ([0-9a-f]{40})$/m, () => `baseline: ${mainSha}`, 'currency baseline');
        next = replaceOne(next, /^# \d{4}-\d{2}-\d{2}: audited source ([0-9a-f]{8});/m, (_, old) => {
            if (old !== oldShort) mismatch('currency source summary');
            return `# ${date}: audited source ${nextShort};`;
        }, 'currency source summary');
        return next;
    }, 'currency block');
    const tick = '`';
    let nextStatus = editBlock(currentStatus);
    nextStatus = replaceOne(nextStatus, /^\*\*Last Verified:\*\* \d{4}-\d{2}-\d{2}\. Exact CI candidate `([0-9a-f]{8})` \(\[saved candidate record\]\(\.\/release-records\/([0-9a-f]{40})-candidate-run\d+-\d+\.json\)\);/m,
        (_, short, full) => {
            if (short !== oldShort || full !== baseline) mismatch('candidate header identity');
            return `**Last Verified:** ${date}. Exact CI candidate ${tick}${nextShort}${tick} (${savedLink});`;
        }, 'candidate header');
    nextStatus = replaceOne(nextStatus, /^\| Repository `main` \(audited source,[^|\n]*\) \| `([0-9a-f]{40})` \| [^\n]*\|$/m,
        (_, old) => {
            if (old !== baseline) mismatch('main table identity');
            return `| Repository ${tick}main${tick} (audited source, ${date}) | ${tick}${mainSha}${tick} | ${ciLink} passed for the exact candidate; ${savedLink}. | Candidate CI only; this record does not establish deployment or journey acceptance. |`;
        }, 'current main table row');
    // A hand-written snapshot must not look like a newly verified machine assertion. Preserve its body, date its scope once.
    const current = /^\*\*Current candidate:\*\* [^\n]+$/m;
    if (current.test(nextStatus)) nextStatus = replaceOne(nextStatus, current,
        (line) => line.replace('**Current candidate:**', `**Owner’s source snapshot (${oldShort}):**`), 'owner candidate snapshot');
    let nextRoadmap = editBlock(roadmap);
    nextRoadmap = replaceOne(nextRoadmap, /^\*\*Last Verified:\*\* \d{4}-\d{2}-\d{2} for the release references only\. The audited source-routing baseline is `([0-9a-f]{8})`\./m,
        (_, old) => {
            if (old !== oldShort) mismatch('roadmap source identity');
            return `**Last Verified:** ${date} for the release references only. The audited source-routing baseline is ${tick}${nextShort}${tick}.`;
        }, 'roadmap release header');

    const edits = { [STATUS]: nextStatus + historicStatus, [ROADMAP]: nextRoadmap };
    if (existingRecordText === undefined) edits[`${RELEASE_RECORDS_DIR}/${validated.fileName}`] = recordText;
    return { state: 'PLAN', baseSha: mainSha, branch: 'automation/release-docs-refresh', edits };
}
