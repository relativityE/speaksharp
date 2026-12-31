"use strict";
/**
 * Confirms a nightly state ref update GitHub already accepted. Right after an update, one read can still answer with the
 * previous commit, or fail (run 52993514030: the claim landed, one read back refused it, and nothing ran). So the READ is
 * repeated a few times; the write never is. Only the exact new commit confirms. Any third commit refuses at once.
 */
const REF = 'refs/heads/nightly-regression-state';
const READ = '/repos/relativityE/speaksharp/git/ref/heads/nightly-regression-state';
const WAITS_MS = Object.freeze([0, 1000, 2000, 4000]);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function stateRefConfirmed({ api, previous, commit, wait = sleep }) {
    for (const ms of WAITS_MS) {
        if (ms) await wait(ms);
        let back;
        try { back = await api('GET', READ); } catch { continue; }
        if (back?.ref !== REF || back.object?.type !== 'commit' || (back.object.sha !== commit && back.object.sha !== previous)) return false;
        if (back.object.sha === commit) return true;
    }
    return false;
}

module.exports = { stateRefConfirmed, WAITS_MS };
