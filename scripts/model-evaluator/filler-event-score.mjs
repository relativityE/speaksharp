/**
 * Pure evaluation-only filler event scoring. No model, audio, browser, network or
 * product counter is invoked. Inputs are independently adjudicated events in ONE
 * shared coordinate system: time from the same audio origin, or reference slots
 * after blinded lexical alignment. The evaluator must not infer timestamps from text.
 * Unknown/incomplete observations remain unmeasured. Labels never guide matching.
 */
const VOCAL = new Set(['um', 'uh', 'ah', 'uncertain']);
const TYPES = [...VOCAL, 'you_know'];
const ZERO = Object.freeze({ count: 0, distance: 0, last: null, ambiguous: false });

function choose(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.count !== b.count) return a.count > b.count ? a : b;
  if (a.distance !== b.distance) return a.distance < b.distance ? a : b;
  // Skipping the same unmatched items in a different order is not ambiguity.
  // Different matched pair lists with equal cost are. Do not pick by filler label.
  return { ...a, ambiguous: a.ambiguous || b.ambiguous || a.last !== b.last };
}

function orderedMatch(ref, got, tolerance) {
  let previous = Array(got.length + 1).fill(ZERO);
  for (let i = 1; i <= ref.length; i++) {
    const row = [ZERO];
    for (let j = 1; j <= got.length; j++) {
      let best = choose(previous[j], row[j - 1]);
      const distance = Math.abs(ref[i - 1].at - got[j - 1].at);
      if (distance <= tolerance) {
        const prev = previous[j - 1];
        const pair = { ref: ref[i - 1], got: got[j - 1], last: prev.last };
        best = choose(best, {
          count: prev.count + 1, distance: prev.distance + distance,
          last: pair, ambiguous: prev.ambiguous,
        });
      }
      row.push(best);
    }
    previous = row;
  }
  return previous[got.length];
}

const missing = reason => ({ status: 'NOT_MEASURED', reason });
function validEvents(events, basis, durationMs) {
  return Array.isArray(events) && events.length <= 1000
    && events.every((e, i) => e && TYPES.includes(e.type)
      && Number.isSafeInteger(e.at) && e.at >= 0 && e.at <= 86_400_000
      && (basis !== 'audio_ms' || e.at <= durationMs)
      && (i === 0 || events[i - 1].at <= e.at));
}
const ratio = (n, d) => d === 0 ? null : n / d;

/**
 * Event positions must be independently supported. For text-only models a
 * blinded reviewer or validated unambiguous lexical aligner supplies reference
 * slots, never guessed milliseconds. For audio events use a frozen tolerance.
 * Empty lists mean observed zero ONLY when both complete flags are explicitly true.
 * `uncertain` is a vocal filler whose exact type the annotators cannot establish.
 */
export function scoreFillerEvents({ basis, tolerance, durationMs, reference, detected,
  referenceComplete, detectionComplete } = {}) {
  if (referenceComplete !== true || detectionComplete !== true
      || reference == null || detected == null) return missing('incomplete_event_observation');
  if (!['audio_ms', 'adjudicated_reference_slot'].includes(basis)
      || !Number.isSafeInteger(tolerance) || tolerance < 0 || tolerance > 86_400_000
      || (basis === 'adjudicated_reference_slot' && tolerance !== 0)
      || !Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > 86_400_000
      || !validEvents(reference, basis, durationMs) || !validEvents(detected, basis, durationMs)) {
    return missing('invalid_event_contract');
  }
  // Make repeated object references independent occurrences, just as JSON rows are.
  reference = reference.map(e => ({ ...e }));
  detected = detected.map(e => ({ ...e }));
  const group = (events, vocal) => events.filter(e => VOCAL.has(e.type) === vocal);
  const results = [true, false].map(vocal => {
    const ref = group(reference, vocal), got = group(detected, vocal);
    const matched = orderedMatch(ref, got, tolerance);
    return { ref, got, matched };
  });
  const matched = results.reduce((sum, r) => sum + r.matched.count, 0);
  const missed = reference.length - matched, invented = detected.length - matched;
  const ambiguous = results.some(r => r.matched.ambiguous);
  const groups = Object.fromEntries(results.map((r, i) => [i === 0 ? 'vocal' : 'you_know', {
    reference: r.ref.length, detected: r.got.length, positioned: r.matched.count,
    missed: r.ref.length - r.matched.count, invented: r.got.length - r.matched.count,
    recall: ratio(r.matched.count, r.ref.length), precision: ratio(r.matched.count, r.got.length),
  }]));
  const base = {
    status: ambiguous ? 'PARTIAL' : 'MEASURED', basis, tolerance, durationMs,
    reference: reference.length, detected: detected.length, positioned: matched, missed, invented,
    recall: ratio(matched, reference.length), precision: ratio(matched, detected.length),
    falsePerMinute: invented * 60000 / durationMs, groups,
  };
  if (ambiguous) return { ...base, labelStatus: 'NOT_MEASURED', labelReason: 'equally_optimal_position_pairings',
    exactLabel: null, wrongLabel: null, labelUncertain: null, exactLabelRate: null, byType: null };
  const byType = Object.fromEntries(TYPES.map(type => [type, {
    reference: reference.filter(e => e.type === type).length,
    detected: detected.filter(e => e.type === type).length,
    positioned: 0, exact: 0, wrong: 0, uncertain: 0, missed: 0, invented: 0,
  }]));
  const matchedDetections = new Set();
  let exactLabel = 0, wrongLabel = 0, labelUncertain = 0;
  for (const { matched: alignment } of results) {
    for (let pair = alignment.last; pair; pair = pair.last) {
      const record = byType[pair.ref.type];
      record.positioned++;
      matchedDetections.add(pair.got);
      if (pair.ref.type === 'uncertain' || pair.got.type === 'uncertain') {
        labelUncertain++; record.uncertain++;
      } else if (pair.ref.type === pair.got.type) {
        exactLabel++; record.exact++;
      } else {
        wrongLabel++; record.wrong++;
      }
    }
  }
  // Reference/detection objects may be structurally equal, but array entries are
  // distinct occurrences. Do not use a label count or aggregate total to match.
  for (const entry of detected) if (!matchedDetections.has(entry)) byType[entry.type].invented++;
  for (const entry of Object.values(byType)) entry.missed = entry.reference - entry.positioned;
  return { ...base, labelStatus: 'MEASURED', exactLabel, wrongLabel, labelUncertain,
    exactLabelRate: ratio(exactLabel, exactLabel + wrongLabel), byType };
}
