import { appendFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SHARED_SCOPE_PATHS = Object.freeze([
    ".github/workflows/stt-evidence.yml",
    "scripts/stt-evidence-workflow-scope.mjs"
]);
export const LANE_PATHS = Object.freeze({
    corpus: Object.freeze([
        "tests/evidence/**",
        "scripts/stt-corpus-lane.ts",
        "scripts/validate-stt-evidence.mjs",
        "frontend/public/models/whisper-base.en/**",
        "frontend/public/models/manifest.json"
    ]),
    worker: Object.freeze([
        "frontend/src/benchmark/private-browser-dropin.ts",
        "frontend/private-dropin.html",
        "frontend/src/services/transcription/engines/**",
        "frontend/src/services/transcription/utils/**",
        "frontend/src/services/transcription/sttConstants.ts",
        "frontend/src/services/transcription/modes/types.ts",
        "frontend/src/contracts/STTEngine.ts",
        "frontend/src/contracts/IPrivateSTTEngine.ts",
        "frontend/src/services/transcription/TranscriptionService.ts",
        "frontend/src/services/SpeechRuntimeController.ts",
        "frontend/src/hooks/useSessionLifecycle.ts",
        "frontend/src/hooks/useSpeechRecognition/**",
        "frontend/src/config/TestFlags.ts",
        "frontend/vite.config.mjs",
        "frontend/public/models/whisper-base.en/**",
        "package.json",
        "pnpm-lock.yaml",
        "scripts/private-v2-worker-evidence.mts",
        "scripts/validate-stt-evidence.mjs",
        "tests/evidence/**",
        "tsconfig.evidence.json"
    ]),
});
const BOTH = Object.freeze({ corpus: true, worker: true });
const SHA = /^[a-f0-9]{40}$/u;
const matches = (path, pattern) => pattern.endsWith('/**')
    ? path.startsWith(pattern.slice(0, -2))
    : path === pattern;

export function selectPaths(paths) {
    const has = (patterns) => patterns.some((pattern) => paths.some((path) => matches(path, pattern)));
    if (has(SHARED_SCOPE_PATHS)) return BOTH;
    const selection = { corpus: has(LANE_PATHS.corpus), worker: has(LANE_PATHS.worker) };
    return selection.corpus || selection.worker ? selection : BOTH;
}

export function selectedLanes(env, readDiff = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) {
    if (env.EVENT === 'workflow_dispatch') {
        if (env.SUITE === 'corpus') return { corpus: true, worker: false };
        if (env.SUITE === 'worker') return { corpus: false, worker: true };
        return BOTH;
    }
    if (env.EVENT !== 'pull_request' || !SHA.test(env.BASE_SHA ?? '') || !SHA.test(env.HEAD_SHA ?? '')) return BOTH;

    try {
        // Mirror a PR three-dot changed-file set. No rename inference: either old or new path may qualify a lane.
        const files = readDiff(['diff', '--name-only', '-z', '--no-renames', `${env.BASE_SHA}...${env.HEAD_SHA}`, '--']);
        return selectPaths(files.split('\0').filter(Boolean));
    } catch {
        // An unavailable diff is never permission to skip evidence.
        return BOTH;
    }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { corpus, worker } = selectedLanes(process.env);
    appendFileSync(process.env.GITHUB_OUTPUT, `corpus=${corpus}\nworker=${worker}\n`);
}
