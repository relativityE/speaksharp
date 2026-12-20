#!/usr/bin/env node
// Early CI job: execute the changed native tests once, check them as full-evidence will, and write the handoff.
// Usage: node scripts/write-native-execution-handoff.mjs --out <absolute path>
import fs from 'node:fs';
import path from 'node:path';
import {buildNativeHandoff} from './lib/nativeEvidenceHandoff.mjs';
import {executionContext,resolveComparisonBase} from './lib/testExecutionEvidence.mjs';
import {runNativeExecution} from './run-test-efficacy.mjs';

const args=process.argv.slice(2);
const out=args.length===2&&args[0]==='--out'?args[1]:null;
if(!out||!path.isAbsolute(out))throw new Error('Usage: write-native-execution-handoff.mjs --out <absolute path>');
fs.rmSync(out,{force:true});
const root=process.cwd();
process.env.TEST_EFFICACY_BASE=resolveComparisonBase(root);
const handoff=buildNativeHandoff({root,provenance:executionContext(root),base:process.env.TEST_EFFICACY_BASE,run:runNativeExecution});
fs.writeFileSync(out,JSON.stringify(handoff));
console.log(`[NativeEvidence] ${handoff.receipts.length} batch receipt(s) checked and handed off`);
