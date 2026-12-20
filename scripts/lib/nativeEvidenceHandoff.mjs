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
  const receipts=[run({provenance,batch:0})];
  for(let batch=1;batch<receipts[0].batch.count;batch++)receipts.push(run({provenance,batch}));
  const handoff={schemaVersion:1,kind:NATIVE_HANDOFF_KIND,provenance,base:base||null,receipts};
  verifyNativeHandoff(handoff,{root,expected:provenance,base,...(files?{files}:{}),...(validate?{validate}:{})});
  return handoff;
}

export function readNativeHandoff(file) {
  let raw;
  try {raw=fs.readFileSync(file,'utf8');}
  catch(error) {if(error.code==='ENOENT')return null;throw error;}
  try {return JSON.parse(raw);}
  catch {throw new Error('Malformed native execution handoff');}
}
