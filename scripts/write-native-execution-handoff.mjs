#!/usr/bin/env node
// Early in full-evidence: execute the changed native tests once and check them, then every other changed test, and write
// the handoff. scripts/write-software-quality-evidence.mjs validates all of it again before it counts.
// Usage: node scripts/write-native-execution-handoff.mjs --out <absolute path>
import fs from 'node:fs';
import path from 'node:path';
import {buildNativeHandoff,everyBatch,verifyTestHandoff} from './lib/nativeEvidenceHandoff.mjs';
import {executionContext,resolveComparisonBase} from './lib/testExecutionEvidence.mjs';
import {runNativeExecution,runPythonExecution,runTestEfficacy,runVitestExecution} from './run-test-efficacy.mjs';

const args=process.argv.slice(2);
const out=args.length===2&&args[0]==='--out'?args[1]:null;
if(!out||!path.isAbsolute(out))throw new Error('Usage: write-native-execution-handoff.mjs --out <absolute path>');
fs.rmSync(out,{force:true});
const root=process.cwd();
process.env.TEST_EFFICACY_BASE=resolveComparisonBase(root);
const provenance=executionContext(root),base=process.env.TEST_EFFICACY_BASE;
const handoff=buildNativeHandoff({root,provenance,base,run:runNativeExecution});
handoff.tests={testEfficacy:runTestEfficacy({provenance}),testExecution:everyBatch(runVitestExecution,provenance),
  pythonTestExecution:everyBatch(runPythonExecution,provenance)};
verifyTestHandoff(handoff,{expected:provenance,base});
fs.writeFileSync(out,JSON.stringify(handoff));
console.log(`[ChangedTests] ${handoff.receipts.length} native, ${handoff.tests.testExecution.length} Vitest and ${handoff.tests.pythonTestExecution.length} Python batch receipt(s) handed off`);
