"use strict";
/**
 * Layout A (PO 12-22 00:33Z): report-only timing for one nightly. Each lane's start and end, from GitHub's own job list for
 * this run, and the run's coaching peak per minute, from the coaching legs' own same-run dispositions
 * (`coachingSentMinutes`, hosted-coaching-entry.cjs). It reads nothing else, writes no state and never sets a verdict: a
 * missing or unreadable input reads as unavailable.
 */
const fs = require('node:fs');
const path = require('node:path');
const { LAYOUT } = require('./nightly-job-gates.cjs');

const GROUPS = Object.freeze([
    ['J1 then J1.e', LAYOUT.prefix],
    ...Object.entries(LAYOUT.lanes).map(([lane, jobs]) => [`${lane} lane`, jobs]),
    ['J6 alone', [LAYOUT.last]],
]);
const COACHING = Object.freeze(['J1', 'J3.a', 'J3.b', 'J8']);
const ms = (t) => (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(t) ? Date.parse(t) : NaN);

/** GitHub names a called workflow's job "<caller job> / <child job>": the caller job is the leg job. */
const legJobOf = (name) => (typeof name === 'string' ? name.split(' / ')[0] : null);

/** Pure. `jobs`: GitHub's job list entries; `minutes`: whole epoch minutes of every coaching request, or null. */
function laneTiming({ jobs, minutes }) {
    const ran = (Array.isArray(jobs) ? jobs : []).filter(j => j && j.conclusion !== 'skipped' && Number.isFinite(ms(j.started_at)));
    const lanes = GROUPS.map(([label, names]) => {
        const own = ran.filter(j => names.includes(legJobOf(j.name)));
        const starts = own.map(j => ms(j.started_at));
        const ends = own.map(j => ms(j.completed_at));
        if (own.length === 0 || ends.some(e => !Number.isFinite(e))) return { lane: label, ran: own.length, start: null, end: null, minutes: null };
        const start = Math.min(...starts), end = Math.max(...ends);
        return { lane: label, ran: new Set(own.map(j => legJobOf(j.name))).size, start: new Date(start).toISOString().replace('.000Z', 'Z'),
            end: new Date(end).toISOString().replace('.000Z', 'Z'), minutes: Math.round((end - start) / 6000) / 10 };
    });
    let peak = null;
    if (Array.isArray(minutes) && minutes.every(Number.isSafeInteger)) {
        const counts = new Map();
        for (const m of minutes) counts.set(m, (counts.get(m) ?? 0) + 1);
        const [minute, count] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [null, 0];
        peak = { requests: minutes.length, perMinute: count, at: minute === null ? null : new Date(minute * 60000).toISOString().replace('.000Z', 'Z') };
    }
    return { schema: 'nightly-lane-timing/v1', lanes, coachingPeak: peak };
}

/** The leg job that runs each coaching dispatch (nightly-job-gates.cjs LAYOUT). */
const COACHING_JOB = Object.freeze({ J1: 'coaching-j1', 'J3.a': 'coaching-j3-a', 'J3.b': 'coaching-j3-b', J8: 'coaching-j8' });

/**
 * Every coaching leg's minutes, or null when the run's full send count cannot be established (Codex on f1d9bd1e: unknown is
 * never zero). A leg adds zero only when it provably sent nothing: its disposition says it was never admitted (refused before
 * any reservation or launch), or it has no disposition and the run's own job list shows its job never started. A leg that was
 * admitted but did not prove its execution, a job that started and left no disposition, or no readable job list, is null.
 */
function readCoachingMinutes(root, runId, jobs) {
    const all = [];
    for (const id of COACHING) {
        const file = path.join(root, `nightly-coaching-${id}-${runId}-1`, id === 'J8' ? 'nightly-j8-disposition.json' : 'nightly-coaching-disposition.json');
        let d;
        try {
            const st = fs.lstatSync(file);
            if (!st.isFile() || st.size > 8192) return null;
            d = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (e) {
            if (e?.code !== 'ENOENT' || !Array.isArray(jobs)) return null;
            const started = jobs.some(j => j && legJobOf(j.name) === COACHING_JOB[id] && j.conclusion !== 'skipped' && Number.isFinite(ms(j.started_at)));
            if (started) return null;
            continue;
        }
        if (d?.executed !== true) {
            if (d?.admitted === false && d?.executed === false) continue;
            return null;
        }
        if (!Array.isArray(d.coachingSentMinutes) || d.coachingSentMinutes.length > 32) return null;
        all.push(...d.coachingSentMinutes);
    }
    return all;
}

function renderLaneTiming(t) {
    const clock = (iso) => (iso ? iso.slice(11, 16) + 'Z' : 'unavailable');
    const lines = ['### Lane timing (report only)', '', '| Lane | Jobs that ran | Start | End | Minutes |', '| --- | --- | --- | --- | --- |'];
    for (const l of t.lanes) lines.push(`| ${l.lane} | ${l.ran} | ${clock(l.start)} | ${clock(l.end)} | ${l.minutes ?? 'unavailable'} |`);
    const p = t.coachingPeak;
    lines.push('', p ? `Coaching peak: ${p.perMinute} request(s) in one minute${p.at ? ` (${clock(p.at)})` : ''}, ${p.requests} in all.`
        : 'Coaching peak: unavailable.');
    return lines.join('\n');
}

module.exports = { laneTiming, readCoachingMinutes, renderLaneTiming, legJobOf, GROUPS, COACHING_JOB };
