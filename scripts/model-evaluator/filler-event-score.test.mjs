import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreFillerEvents } from './filler-event-score.mjs';
const e = (at,type) => ({ at,type });
const score = (reference, detected, extra = {}) => scoreFillerEvents({
  basis:'audio_ms', tolerance:200, durationMs:60000,
  reference, detected, referenceComplete:true, detectionComplete:true, ...extra,
});
test('equal totals hide a miss and false insertion', () => {
  const r = score([e(1000,'um'),e(5000,'uh')],[e(1000,'um'),e(8000,'ah')]);
  assert.equal(r.positioned,1); assert.equal(r.missed,1); assert.equal(r.invented,1);
  assert.equal(r.exactLabel,1); assert.equal(r.recall,.5); assert.equal(r.precision,.5);
  assert.equal(r.falsePerMinute,1);
});
test('correct position with wrong label is not correct exact label', () => {
  const r = score([e(1000,'uh')],[e(1100,'ah')]);
  assert.equal(r.positioned,1); assert.equal(r.wrongLabel,1); assert.equal(r.exactLabel,0);
  assert.equal(r.byType.uh.wrong,1); assert.equal(r.byType.ah.invented,0);
});
test('duplicate predictions do not earn additional matches', () => {
  const r = score([e(1000,'um')],[e(1000,'um'),e(1150,'um')]);
  assert.equal(r.positioned,1); assert.equal(r.invented,1);
});
test('truth is not guessed when repeated reference anchors yield ambiguous pairings', () => {
  const r = score([e(2,'um'),e(2,'uh')],[e(2,'uh')],{basis:'adjudicated_reference_slot',tolerance:0});
  assert.equal(r.status,'PARTIAL'); assert.equal(r.positioned,1); assert.equal(r.missed,1);
  assert.equal(r.exactLabel,null); assert.equal(r.byType,null);
});
test('skip ordering alone does not make an otherwise unique match ambiguous', () => {
  const r = score([e(1000,'um'),e(6000,'um')],[e(3000,'ah'),e(6000,'um')]);
  assert.equal(r.status,'MEASURED'); assert.equal(r.exactLabel,1);
});
test('uncertain reference labels do not become exact hits or wrong labels', () => {
  const r = score([e(1000,'uncertain')],[e(1100,'ah')]);
  assert.equal(r.positioned,1); assert.equal(r.labelUncertain,1);
  assert.equal(r.exactLabelRate,null);
});
test('lexical you know is separate from vocal fillers', () => {
  const r = score([e(1000,'uh')],[e(1000,'you_know')]);
  assert.equal(r.positioned,0); assert.equal(r.groups.vocal.missed,1);
  assert.equal(r.groups.you_know.invented,1);
});
test('observed zero is different from no measurement', () => {
  const r = score([],[]);
  assert.equal(r.status,'MEASURED'); assert.equal(r.invented,0); assert.equal(r.recall,null);
  assert.equal(score([],[],{detectionComplete:false}).status,'NOT_MEASURED');
  assert.equal(score([],null).status,'NOT_MEASURED');
});
test('silence with invented filler yields false positive, not zero', () => {
  const r = score([],[e(900,'um')]);
  assert.equal(r.invented,1); assert.equal(r.falsePerMinute,1); assert.equal(r.precision,0);
});
test('reject invented timestamps, invalid chronological order and unfrozen slot tolerance', () => {
  assert.equal(score([e(60001,'um')],[]).status,'NOT_MEASURED');
  assert.equal(score([e(5000,'um'),e(3000,'ah')],[]).status,'NOT_MEASURED');
  assert.equal(score([e(2,'um')],[],{basis:'adjudicated_reference_slot',tolerance:1}).status,'NOT_MEASURED');
});
test('maximizes matched events before minimizing error; labels do not guide pairing', () => {
  const r = score([e(1000,'um'),e(1200,'uh')],[e(850,'uh'),e(1050,'um')]);
  assert.equal(r.positioned,2); assert.equal(r.wrongLabel,2);
});

test('repeated event objects remain separate and ambiguous labels are withheld', () => {
  const duplicate = e(1000,'um');
  const r = score([e(1000,'um')],[duplicate,duplicate]);
  assert.equal(r.positioned,1); assert.equal(r.invented,1);
  assert.equal(r.status,'PARTIAL'); assert.equal(r.exactLabel,null);
});
test('precision and recall are unaffected by exchanging exact labels', () => {
  const r = score([e(1000,'ah'),e(2000,'uh')],[e(1000,'uh'),e(2000,'ah')]);
  assert.equal(r.positioned,2); assert.equal(r.exactLabel,0); assert.equal(r.wrongLabel,2);
  assert.equal(r.recall,1); assert.equal(r.precision,1);
});
