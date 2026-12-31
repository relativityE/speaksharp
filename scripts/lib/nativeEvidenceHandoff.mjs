// Native (Deno/Node) execution evidence, produced once before the test shards and consumed by full-evidence.
// The early job runs every batch and applies the same check full-evidence applies, so a skipped, failed, zero-test or
// unregistered native test fails there, before the shards. full-evidence then re-checks the handed-over receipts
// against its own provenance, checkout and runtime instead of executing them again. Missing or mismatched evidence
// fails closed; it never falls back to an empty pass.
import fs from 'node:fs';
import {assertProvenance,changedEvidencePaths,validateNativeExecution} from './testExecutionEvidence.mjs';

export const NATIVE_HANDOFF_KIND='native-execution-handoff';

export function verifyNativeHandoff(handoff,{root,expected,base,files=changedEvidencePaths(root,base),
  validate=validateNativeExecution}={}) {
  if(handoff===null||handoff===undefined)throw new Error('NOT RUN: early native execution evidence missing');
  if(handoff.schemaVersion!==1||handoff.kind!==NATIVE_HANDOFF_KIND||!Array.isArray(handoff.receipts)||!handoff.receipts.length)
    throw new Error('Malformed native execution handoff');
  assertProvenance(handoff.provenance,expected);
  if(handoff.base!==(base||null))throw new Error('Wrong native execution handoff comparison base');
  validate(handoff.receipts,{root,expected,base,files});
  return handoff.receipts;
}

export function buildNativeHandoff({root,provenance,base,run,files,validate}) {
  const receipts=everyBatch(run,provenance);
  const handoff={schemaVersion:1,kind:NATIVE_HANDOFF_KIND,provenance,base:base||null,receipts};
  verifyNativeHandoff(handoff,{root,expected:provenance,base,...(files?{files}:{}),...(validate?{validate}:{})});
  return handoff;
}

// The other changed tests, executed in the same early step while the unit and browser jobs still run. They are bound to
// this checkout, run and attempt here; executionCoverage then validates every receipt in full, exactly as it does for
// receipts the writer executes itself.
export const TEST_HANDOFF_KINDS=['testEfficacy','testExecution','pythonTestExecution'];
export function verifyTestHandoff(handoff,{expected,base}={}) {
  const tests=handoff?.tests;
  if(!tests||typeof tests!=='object'||JSON.stringify(Object.keys(tests).sort())!==JSON.stringify([...TEST_HANDOFF_KINDS].sort()))
    throw new Error('NOT RUN: early changed-test evidence missing');
  assertProvenance(handoff.provenance,expected);
  if(handoff.base!==(base||null))throw new Error('Wrong changed-test handoff comparison base');
  for(const kind of TEST_HANDOFF_KINDS) {
    const receipts=kind==='testEfficacy'?[tests[kind]]:tests[kind];
    if(!Array.isArray(receipts)||!receipts.length)throw new Error(`NOT RUN: early ${kind} evidence missing`);
    for(const receipt of receipts)assertProvenance(receipt?.provenance,expected);
  }
  return tests;
}

// One invocation executes one batch of at most eight; batch 0 reports how many batches the selection needs.
export function everyBatch(run,provenance) {
  const receipts=[run({provenance,batch:0})];
  for(let batch=1;batch<receipts[0].batch.count;batch++)receipts.push(run({provenance,batch}));
  return receipts;
}

export function readNativeHandoff(file) {
  let raw;
  try {raw=fs.readFileSync(file,'utf8');}
  catch(error) {if(error.code==='ENOENT')return null;throw error;}
  try {return JSON.parse(raw);}
  catch {throw new Error('Malformed native execution handoff');}
}
