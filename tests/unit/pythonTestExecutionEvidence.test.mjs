import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PYTHON_INPUT_CONTRACTS,producePythonReceipt,pythonPhaseDiagnostics,selectPythonContracts,validatePythonReceipt} from '../../scripts/lib/pythonTestExecutionEvidence.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const here=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(here,'../..');

function realRuntimeOptions(f) {
  const nativeBinding=process.env.TEST_EFFICACY_BINDING?JSON.parse(process.env.TEST_EFFICACY_BINDING):null;
  const pinned=nativeBinding?.pythonFixture;
  if(nativeBinding?.phase==='native-execution') {
    assert.ok(pinned && path.isAbsolute(pinned.execPath), 'native receipt tests require a bound Python interpreter');
    assert.equal(hash(fs.readFileSync(pinned.execPath)),pinned.sha256,'bound Python fixture executable bytes');
  }
  const execPath=pinned?.execPath??fs.realpathSync(execFileSync('which',['python3'],{encoding:'utf8'}).trim());
  const version=execFileSync(execPath,['-c','import sys; print(".".join(map(str, sys.version_info[:3])))'],{encoding:'utf8'}).trim();
  const yamlFile=path.join(f.root,'yaml','__init__.py');
  const realExec=fs.realpathSync(execFileSync(execPath,['-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim());
  const identity={execPath:realExec,executableSha256:hash(fs.readFileSync(realExec)),version,yamlVersion:'6.0.2',yamlFile,yamlSha256:hash(fs.readFileSync(yamlFile))};
  return {execPath,spawn:()=>({status:0,signal:null,error:null,stdout:JSON.stringify(identity)})};
}

function fixture() {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'python-evidence-test-')));
  for(const directory of ['scripts/lib','tools/cloud-test/tests','bin','yaml','pdfjs'])fs.mkdirSync(path.join(root,directory),{recursive:true});
  fs.copyFileSync(path.join(repo,'scripts/lib/python-unittest-reporter.py'),path.join(root,'scripts/lib/python-unittest-reporter.py'));
  const testFile='tools/cloud-test/tests/test_example.py';fs.writeFileSync(path.join(root,testFile),'import unittest\nclass Example(unittest.TestCase):\n def test_ok(self): self.assertTrue(True)\n');
  const yamlFile=path.join(root,'yaml','__init__.py');fs.writeFileSync(yamlFile,"__version__ = '6.0.2'\n");
  const executable=path.join(root,'bin','python3.cjs');
  fs.writeFileSync(executable,`#!${process.execPath}\nconst fs=require('fs'),crypto=require('crypto');\nconst hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');\nconst yaml=${JSON.stringify(yamlFile)};\nif(process.argv.includes('-c')){console.log(JSON.stringify({execPath:process.argv[1],executableSha256:hash(process.argv[1]),version:'3.12.11',yamlVersion:'6.0.2',yamlFile:yaml,yamlSha256:hash(yaml)}));process.exit(0);}\nconst b=JSON.parse(process.env.PYTHON_TEST_EVIDENCE_BINDING);\nfs.writeFileSync(b.receiptFile,JSON.stringify({schemaVersion:1,binding:b,runtime:b.runtime,collected:['_evidence.test_ok'],outcomes:[{id:'_evidence.test_ok',status:'passed'}],sourceReads:b.sourceFiles??[]}));\n`);
  fs.chmodSync(executable,0o755);
  fs.symlinkSync(path.basename(executable),path.join(root,'bin','python3'));
  const environment={CT_REQUIRE_INTEGRATION:'1'};
  for(const name of ['CLOUD_TEST_YML','CT_PROOF_FILE','CT_BROWSER_RECEIPT']) {
    const file=path.join(root,name.toLowerCase());fs.writeFileSync(file,name);environment[name]=file;
  }
  const browser=path.join(root,'bin','chrome');fs.writeFileSync(browser,'installed browser');fs.chmodSync(browser,0o755);
  environment.CT_CHROME=browser;environment.CT_EXISTING_PDFJS_DIR=path.join(root,'pdfjs');
  fs.writeFileSync(path.join(environment.CT_EXISTING_PDFJS_DIR,'package.json'),'{}');
  const provenance={schemaVersion:1,invocation:'00000000-0000-4000-8000-000000000001',source:'local',runId:null,runAttempt:null,
    commit:'a'.repeat(40),tree:'b'.repeat(40),snapshotSha256:'c'.repeat(64)};
  return {root,testFile,executable,provenance,environment,oldPath:process.env.PATH};
}

test('Python receipts bind exact source/runtime and reject result tampering',()=>{
  const f=fixture();process.env.PATH=[path.dirname(f.executable),f.oldPath].join(path.delimiter);
  try {
    assert.deepEqual(selectPythonContracts([f.testFile,'tests/unit/test_outside.py']),[{testFile:f.testFile,consumerExecution:true,batch:0}]);
    const receipt=producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[f.testFile],batch:0,
      environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:{execPath:f.executable}});
    assert.deepEqual([...validatePythonReceipt(receipt,{root:f.root,base:'d'.repeat(40),provenance:f.provenance,
      files:[f.testFile],environment:f.environment})],[f.testFile]);
    for(const mutate of [
      r=>{r.tests[0].phase.report.outcomes[0].status='skipped';},
      r=>{r.tests[0].phase.report.outcomes.push({...r.tests[0].phase.report.outcomes[0]});},
      r=>{r.tests[0].phase.binding.testSha256='0'.repeat(64);},
      r=>{r.tests[0].phase.execution.processCleanup={status:'unknown'};},
    ]) {
      const changed=structuredClone(receipt);mutate(changed);
      assert.throws(()=>validatePythonReceipt(changed,{root:f.root,base:'d'.repeat(40),provenance:f.provenance,
        files:[f.testFile],environment:f.environment}));
    }
  } finally {process.env.PATH=f.oldPath;fs.rmSync(f.root,{recursive:true,force:true});}
});

test('coverage distinguishes exact Python method calls, input bytes and module execution',async()=>{
  const {executionCoverage,pythonExecutionClaim}=await import('../../scripts/lib/testExecutionEvidence.mjs');
  assert.equal(pythonExecutionClaim({runner:'python-unittest-input',testMethod:'Fixture.test_reads_bytes'},false),
    'registered input bytes read by its Python test module; not a behavioral verdict',
    'an exact method selection does not by itself witness a source callable');
  const f=fixture();
  const saved=Object.fromEntries(Object.keys(f.environment).map(key=>[key,process.env[key]]));
  process.env.PATH=[path.dirname(f.executable),f.oldPath].join(path.delimiter);
  Object.assign(process.env,f.environment);
  try {
    const source='tools/cloud-test/scripts/aggregate_receiver.py';
    const {inputFile}=PYTHON_INPUT_CONTRACTS.find(item=>item.inputFile.endsWith('plan-facts.PLACEHOLDER.json'));
    const files=[source,inputFile,f.testFile];
    for(const file of [...files,...selectPythonContracts(files).map(item=>item.testFile)]) {
      fs.mkdirSync(path.dirname(path.join(f.root,file)),{recursive:true});
      fs.writeFileSync(path.join(f.root,file),'# synthetic receipt fixture\n');
    }
    const body=fs.readFileSync(f.executable,'utf8');
    const old="collected:['_evidence.test_ok'],outcomes:[{id:'_evidence.test_ok',status:'passed'}],sourceReads:b.sourceFiles??[]";
    assert.ok(body.includes(old));
    const replacement=`collected:[id],outcomes:[{id,status:'passed'}],sourceCalls:calls,sourceReads:(b.sourceFiles??[]).filter(row=>!calls.some(c=>c.file===row.file))`;
    fs.writeFileSync(f.executable,body.replace('fs.writeFileSync(b.receiptFile',`const id=b.testMethod?'_evidence_'+crypto.createHash('sha256').update(b.testFile).digest('hex')+'.'+b.testMethod:'_evidence.test_ok';
const calls=(b.sourceCalls??[]).map(call=>({...call,sha256:b.sourceFiles.find(row=>row.file===call.file).sha256}));
fs.writeFileSync(b.receiptFile`).replace(old,replacement));
    execFileSync('git',['init','-q'],{cwd:f.root});
    const options={root:f.root,base:null,provenance:f.provenance,files,batch:0,
      environment:f.environment,drain:()=>({status:'drained'})};
    const python=producePythonReceipt(options);
    const report=executionCoverage(files,{root:f.root,base:null,expected:f.provenance,python});
    assert.deepEqual(report.rows.map(({file,status,claim})=>[file,status,claim]),[
      [source,'EXECUTED','exact registered Python method and source call observed; not browser/database/live acceptance'],
      [inputFile,'EXECUTED','registered input bytes read by its Python test module; not a behavioral verdict'],
      [f.testFile,'EXECUTED','actual Python unittest collection and execution only; not browser/database/live acceptance'],
    ]);
  } finally {
    for(const [key,value] of Object.entries(saved)) {
      if(value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
    process.env.PATH=f.oldPath;
    fs.rmSync(f.root,{recursive:true,force:true});
  }
});

test('real Python reporter credits only the exact input actually consumed by its selected test',()=>{
  const f=fixture(),contract=PYTHON_INPUT_CONTRACTS.find(item=>item.inputFile.endsWith('plan-facts.PLACEHOLDER.json'));
  try {
    const consumer=`import unittest\nfrom pathlib import Path\nclass Input(unittest.TestCase):\n def test_reads_input(self):\n  source=Path(__file__).resolve().parents[3]/${JSON.stringify(contract.inputFile)}\n  self.assertEqual(source.read_text(), '{"fixture":true}\\n')\n`;
    for(const [file,bytes] of [[contract.inputFile,'{"fixture":true}\n'],[contract.testFile,consumer]]) {
      fs.mkdirSync(path.dirname(path.join(f.root,file)),{recursive:true});fs.writeFileSync(path.join(f.root,file),bytes);
    }
    const files=[contract.inputFile],selected=selectPythonContracts(files);
    assert.deepEqual(selected,[{testFile:contract.testFile,sourceFiles:[contract.inputFile],batch:0}]);
    const receipt=producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files,batch:0,
      environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:realRuntimeOptions(f)});
    assert.deepEqual([...validatePythonReceipt(receipt,{root:f.root,base:'d'.repeat(40),provenance:f.provenance,
      files,environment:f.environment,runtimeOptions:realRuntimeOptions(f)})],[contract.inputFile]);
    assert.deepEqual(receipt.tests[0].phase.report.sourceReads,receipt.tests[0].phase.binding.sourceFiles);
    const stale=structuredClone(receipt);stale.tests[0].phase.report.sourceReads[0].sha256='0'.repeat(64);
    assert.throws(()=>validatePythonReceipt(stale,{root:f.root,base:'d'.repeat(40),provenance:f.provenance,
      files,environment:f.environment,runtimeOptions:realRuntimeOptions(f)}),/consumption absent/);
    fs.writeFileSync(path.join(f.root,contract.inputFile),'{"fixture":"changed"}\n');
    assert.throws(()=>validatePythonReceipt(receipt,{root:f.root,base:'d'.repeat(40),provenance:f.provenance,
      files,environment:f.environment,runtimeOptions:realRuntimeOptions(f)}),/source|binding/i);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});

test('nightly synthetic template is bound only to the test that reads it',()=>{
  const contract=PYTHON_INPUT_CONTRACTS.find(item=>item.inputFile.endsWith('nightly-template.synthetic.json'));
  assert.deepEqual(contract,{
    inputFile:'tools/cloud-test/tests/fixtures/nightly-template.synthetic.json',
    testFile:'tools/cloud-test/tests/test_nightly_request.py',
  });
  assert.deepEqual(selectPythonContracts([contract.inputFile]),[
    {testFile:contract.testFile,sourceFiles:[contract.inputFile],batch:0},
  ]);
});

test('real Python reporter credits nonempty lines returned by readlines',()=>{
  const f=fixture(),contract=PYTHON_INPUT_CONTRACTS.find(item=>item.inputFile.endsWith('plan-facts.PLACEHOLDER.json'));
  try {
    const consumer=`import unittest\nfrom pathlib import Path\nclass Input(unittest.TestCase):\n def test_reads_lines(self):\n  source=Path(__file__).resolve().parents[3]/${JSON.stringify(contract.inputFile)}\n  with source.open() as handle: self.assertEqual(handle.readlines(), ['{"fixture":true}\\n'])\n`;
    for(const [file,bytes] of [[contract.inputFile,'{"fixture":true}\n'],[contract.testFile,consumer]]) {
      fs.mkdirSync(path.dirname(path.join(f.root,file)),{recursive:true});fs.writeFileSync(path.join(f.root,file),bytes);
    }
    const receipt=producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[contract.inputFile],batch:0,
      environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:realRuntimeOptions(f)});
    assert.deepEqual([...validatePythonReceipt(receipt,{root:f.root,base:'d'.repeat(40),provenance:f.provenance,
      files:[contract.inputFile],environment:f.environment,runtimeOptions:realRuntimeOptions(f)})],[contract.inputFile]);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});

test('real Python reporter refuses non-consumption, open-only, failed-open, zero-read, EOF readlines and substituted input reads',()=>{
  const contract=PYTHON_INPUT_CONTRACTS.find(item=>item.inputFile.endsWith('plan-facts.PLACEHOLDER.json'));
  for(const mode of ['non-consumption','open-only','failed-open','zero-read','eof-readlines','substitution']) {
    const f=fixture();
    try {
      fs.mkdirSync(path.dirname(path.join(f.root,contract.inputFile)),{recursive:true});
      fs.mkdirSync(path.dirname(path.join(f.root,contract.testFile)),{recursive:true});
      fs.writeFileSync(path.join(f.root,contract.inputFile),'{"fixture":true}\n');
      fs.writeFileSync(path.join(f.root,'substitute.json'),'{"fixture":true}\n');
      const operations={
        'non-consumption':'self.assertTrue(True)',
        'open-only':`(Path(__file__).resolve().parents[3]/${JSON.stringify(contract.inputFile)}).open().close()`,
        'failed-open':`source=Path(__file__).resolve().parents[3]/${JSON.stringify(contract.inputFile)}; moved=source.with_name(source.name+'.moved'); source.rename(moved); self.assertRaises(FileNotFoundError, source.open); moved.rename(source)`,
        'zero-read':`source=Path(__file__).resolve().parents[3]/${JSON.stringify(contract.inputFile)}; handle=source.open(); self.assertEqual(handle.read(0), ''); handle.close()`,
        'eof-readlines':`source=Path(__file__).resolve().parents[3]/${JSON.stringify(contract.inputFile)}; handle=source.open(); handle.seek(0, 2); self.assertEqual(handle.readlines(), []); handle.close()`,
        substitution:"self.assertEqual((Path(__file__).resolve().parents[3]/'substitute.json').read_text(), '{\\\"fixture\\\":true}\\n')",
      };
      fs.writeFileSync(path.join(f.root,contract.testFile),`import unittest\nfrom pathlib import Path\nclass Input(unittest.TestCase):\n def test_operation(self): ${operations[mode]}\n`);
      assert.throws(()=>producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[contract.inputFile],batch:0,
        environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:realRuntimeOptions(f)}),/consumption absent/);
    } finally {fs.rmSync(f.root,{recursive:true,force:true});}
  }
});

test('Python selection refuses unbounded and empty receipts cannot credit tests',()=>{
  const files=Array.from({length:65},(_,n)=>`tools/cloud-test/tests/test_${n}.py`);
  assert.throws(()=>selectPythonContracts(files),/exceeds 8 batches/);
  const f=fixture();
  try {
    const receipt=producePythonReceipt({root:f.root,provenance:f.provenance,files:[],batch:0,environment:{},
      drain:()=>({status:'drained'}),runtimeOptions:{execPath:'/missing-python'}});
    assert.equal(receipt.status,'not-applicable');assert.deepEqual(receipt.tests,[]);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});

test('installed reporter emits the exact runtime shape consumed by the validator',()=>{
  const f=fixture(),runtimeOptions=realRuntimeOptions(f);
  try {
    fs.writeFileSync(path.join(f.root,'tools/cloud-test/tests/_fixtures.py'),'VALUE = 7\n');
    fs.writeFileSync(path.join(f.root,f.testFile),'import unittest\nfrom _fixtures import VALUE\nclass Example(unittest.TestCase):\n def test_ok(self): self.assertEqual(VALUE, 7)\n');
    const receipt=producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[f.testFile],batch:0,
      environment:f.environment,drain:()=>({status:'drained'}),
      runtimeOptions});
    assert.deepEqual(receipt.tests[0].phase.report.runtime,receipt.tests[0].phase.binding.runtime);
    assert.equal(receipt.tests[0].phase.report.outcomes[0].status,'passed');
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});

test('Python package environment is exact, bounded and revalidated before credit',()=>{
  const f=fixture();process.env.PATH=[path.dirname(f.executable),f.oldPath].join(path.delimiter);
  try {
    const args={root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[f.testFile],batch:0,
      environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:{execPath:f.executable}};
    const receipt=producePythonReceipt(args);
    fs.writeFileSync(f.environment.CT_PROOF_FILE,'changed proof');
    assert.throws(()=>validatePythonReceipt(receipt,{root:f.root,base:'d'.repeat(40),provenance:f.provenance,
      files:[f.testFile],environment:f.environment}),/environment|binding/);
    assert.throws(()=>producePythonReceipt({...args,environment:{...f.environment,CT_REQUIRE_INTEGRATION:'0'}}),/CT_REQUIRE_INTEGRATION/);
  } finally {process.env.PATH=f.oldPath;fs.rmSync(f.root,{recursive:true,force:true});}
});

test('Python execution failures hash untrusted IDs and retain only bounded selected-phase diagnostics',()=>{
  const f=fixture();process.env.PATH=[path.dirname(f.executable),f.oldPath].join(path.delimiter);
  try {
    const source=fs.readFileSync(f.executable,'utf8')
      .replace("id:'_evidence.test_ok',status:'passed'","id:'DO_NOT_LEAK',status:'failed'")
      .concat("\nconsole.error('DO-NOT-LEAK-CHILD-OUTPUT'); process.exit(7);\n");
    fs.writeFileSync(f.executable,source);fs.chmodSync(f.executable,0o755);
    assert.throws(()=>producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[f.testFile],batch:0,
      environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:{execPath:f.executable}}),error=>{
      assert.match(error.message,/Python execution failed or did not drain/);
      assert.equal(error.diagnostics.testFile,f.testFile);
      assert.equal(error.diagnostics.batch,0);
      assert.equal(error.diagnostics.status,7);
      assert.equal(error.diagnostics.cleanupStatus,'drained');
      assert.deepEqual(error.diagnostics.failedTests,[{index:0,status:'failed',idSha256:hash('DO_NOT_LEAK')}]);
      assert.doesNotMatch(error.message,/DO[_-]NOT[_-]LEAK|PATH|HOME/);
      return true;
    });
  } finally {process.env.PATH=f.oldPath;fs.rmSync(f.root,{recursive:true,force:true});}
});

test('missing Python receipts preserve exit and cleanup state without child output',()=>{
  const f=fixture();process.env.PATH=[path.dirname(f.executable),f.oldPath].join(path.delimiter);
  try {
    assert.throws(()=>producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[f.testFile],batch:0,
      environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:{execPath:f.executable},
      spawn:()=>({pid:4242,status:null,signal:'SIGKILL',error:Object.assign(new Error('DO-NOT-LEAK'),{code:'ETIMEDOUT'}),stdout:'PRIVATE',stderr:'PRIVATE'})}),error=>{
      assert.match(error.message,/Python execution receipt missing/);
      assert.equal(error.diagnostics.testFile,f.testFile);
      assert.equal(error.diagnostics.status,null);
      assert.equal(error.diagnostics.signal,'SIGKILL');
      assert.equal(error.diagnostics.error,'ETIMEDOUT');
      assert.equal(error.diagnostics.cleanupStatus,'drained');
      assert.deepEqual(error.diagnostics.failedTests,[]);
      assert.doesNotMatch(error.message,/DO-NOT-LEAK|PRIVATE/);
      return true;
    });
  } finally {process.env.PATH=f.oldPath;fs.rmSync(f.root,{recursive:true,force:true});}
});

test('Python diagnostics refuse malformed IDs, oversized inventories and arbitrary process fields',()=>{
  const contract={testFile:'tools/cloud-test/tests/test_example.py',batch:0};
  const oversized='DO_NOT_LEAK'.repeat(1000);
  const malformed=pythonPhaseDiagnostics({binding:{phaseId:'DO_NOT_LEAK'},execution:{status:999,signal:'DO_NOT_LEAK',error:'DO_NOT_LEAK',processCleanup:{status:'DO_NOT_LEAK'}},
    report:{outcomes:[{id:{secret:'DO_NOT_LEAK'},status:'failed'},{id:oversized,status:'error'}]}},contract);
  assert.equal(malformed.phaseId,null);assert.equal(malformed.status,'invalid');assert.equal(malformed.signal,'invalid');assert.equal(malformed.error,'invalid');
  assert.equal(malformed.cleanupStatus,'invalid');
  assert.deepEqual(malformed.failedTests,[{index:0,status:'failed',idSha256:null},{index:1,status:'error',idSha256:null}]);
  assert.doesNotMatch(JSON.stringify(malformed),/DO_NOT_LEAK/);
  const tooMany=pythonPhaseDiagnostics({report:{outcomes:Array.from({length:4097},()=>({id:'DO_NOT_LEAK',status:'failed'}))}},contract);
  assert.equal(tooMany.receiptShape,'oversized');assert.deepEqual(tooMany.failedTests,[]);
  assert.doesNotMatch(JSON.stringify(tooMany),/DO_NOT_LEAK/);
  for(const phaseId of [['00000000-0000-4000-8000-000000000001'],[['00000000-0000-4000-8000-000000000001']]]) {
    const diagnostic=pythonPhaseDiagnostics({binding:{phaseId},report:{outcomes:[]}},contract);
    assert.equal(diagnostic.phaseId,null);assert.doesNotMatch(JSON.stringify(diagnostic),/00000000/);
  }
});

test('valid JSON with invalid binding, collection or inventory keeps safe phase context',()=>{
  const f=fixture();process.env.PATH=[path.dirname(f.executable),f.oldPath].join(path.delimiter);
  try {
    const invalidReports=[
      {report:()=>null,error:/reporter binding/},
      {report:()=>({schemaVersion:1}),error:/reporter binding/},
      {report:binding=>({schemaVersion:1,binding,runtime:binding.runtime,collected:['one'],outcomes:[],sourceReads:binding.sourceFiles??[]}),error:/collection absent/},
      {report:binding=>({schemaVersion:1,binding,runtime:binding.runtime,collected:['one'],outcomes:[{id:'two',status:'passed'}],sourceReads:binding.sourceFiles??[]}),error:/inventory differs/},
    ];
    for(const invalid of invalidReports) {
      assert.throws(()=>producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[f.testFile],batch:0,
        environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:{execPath:f.executable},spawn:(_command,_args,options)=>{
          const binding=JSON.parse(options.env.PYTHON_TEST_EVIDENCE_BINDING);
          fs.writeFileSync(binding.receiptFile,JSON.stringify(invalid.report(binding)));
          return {pid:4242,status:0,signal:null,error:null,stdout:'PRIVATE',stderr:'PRIVATE'};
        }}),error=>{
        assert.equal(error.diagnostics.testFile,f.testFile);assert.equal(error.diagnostics.batch,0);
        assert.match(error.message,invalid.error);assert.doesNotMatch(error.message,/PRIVATE|DO_NOT_LEAK/);return true;
      });
    }
  } finally {process.env.PATH=f.oldPath;fs.rmSync(f.root,{recursive:true,force:true});}
});

test('oversized Python receipt is refused before JSON processing with bounded context',()=>{
  const f=fixture();process.env.PATH=[path.dirname(f.executable),f.oldPath].join(path.delimiter);
  try {
    assert.throws(()=>producePythonReceipt({root:f.root,base:'d'.repeat(40),provenance:f.provenance,files:[f.testFile],batch:0,
      environment:f.environment,drain:()=>({status:'drained'}),runtimeOptions:{execPath:f.executable},spawn:(_command,_args,options)=>{
        const binding=JSON.parse(options.env.PYTHON_TEST_EVIDENCE_BINDING);
        fs.writeFileSync(binding.receiptFile,Buffer.alloc(2*1024*1024+1,65));
        return {pid:4242,status:0,signal:null,error:null,stdout:'PRIVATE',stderr:'PRIVATE'};
      }}),error=>{
      assert.match(error.message,/receipt too large/);assert.equal(error.diagnostics.receiptShape,'oversized');
      assert.deepEqual(error.diagnostics.failedTests,[]);assert.doesNotMatch(error.message,/PRIVATE/);return true;
    });
  } finally {process.env.PATH=f.oldPath;fs.rmSync(f.root,{recursive:true,force:true});}
});

test('source-only cloud request edits require their composed Python method', async()=>{
  const {changedEvidencePaths}=await import('../../scripts/lib/testExecutionEvidence.mjs');
  const f=fixture();
  try {
    const git=(...args)=>execFileSync('git',['-C',f.root,...args],{encoding:'utf8'}).trim();
    git('init','-q');
    git('config','user.email','fixture@example.test');
    git('config','user.name','Fixture');
    const sources=['aggregate_receiver','check_gates'].map(name=>`tools/cloud-test/scripts/${name}.py`);
    const consumer='tools/cloud-test/tests/test_init_run_inputs.py';
    for(const file of [...sources,consumer]) {
      fs.mkdirSync(path.dirname(path.join(f.root,file)),{recursive:true});
      fs.writeFileSync(path.join(f.root,file),'# baseline\n');
    }
    git('add','.');git('commit','-qm','baseline');
    const base=git('rev-parse','HEAD');
    for(const file of sources)fs.appendFileSync(path.join(f.root,file),'# source-only edit\n');
    assert.deepEqual(changedEvidencePaths(f.root,base),sources);
    assert.deepEqual(selectPythonContracts(sources),[{
      testFile:consumer,sourceFiles:sources,
      testMethod:'ContinuityCheckpoint.test_prepare_admits_only_the_supplied_envelope_and_the_real_builder_binding_accepts_the_placed_bytes',
      batch:0,
    }]);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});

test('exact cloud request method must call the two bound sources, not just import or read them',()=>{
  const f=fixture();
  try {
    const files=['aggregate_receiver','check_gates'].map(name=>`tools/cloud-test/scripts/${name}.py`);
    const [{testFile,testMethod}]=selectPythonContracts(files);
    const method=testMethod.split('.')[1];
    const sources=[
      'from check_gates import authenticated_chain\ndef receive_bundle(): return authenticated_chain()\n',
      'def authenticated_chain(): return 5\n',
    ];
    const put=(file,bytes)=>{
      fs.mkdirSync(path.dirname(path.join(f.root,file)),{recursive:true});
      fs.writeFileSync(path.join(f.root,file),bytes);
    };
    files.forEach((file,index)=>put(file,sources[index]));
    const prefix=`import sys, unittest\nfrom pathlib import Path\nsys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))\nfrom aggregate_receiver import receive_bundle\nclass ContinuityCheckpoint(unittest.TestCase):\n def ${method}(self):\n`;
    put(testFile,prefix+"  self.assertEqual(receive_bundle(),5)\n def test_unrelated(self): self.fail()\n");
    const options={root:f.root,base:'d'.repeat(40),provenance:f.provenance,files,environment:f.environment,
      drain:()=>({status:'drained'}),runtimeOptions:realRuntimeOptions(f)};
    const receipt=producePythonReceipt(options);
    assert.deepEqual([...validatePythonReceipt(receipt,options)],files);
    const altered=structuredClone(receipt);
    altered.tests[0].phase.report.collected[0]='neighbor.test_unrelated';
    altered.tests[0].phase.report.outcomes[0].id='neighbor.test_unrelated';
    assert.throws(()=>validatePythonReceipt(altered,options),/method missing or substituted/);
    const stale=structuredClone(receipt);
    stale.tests[0].phase.report.sourceCalls[0].sha256='0'.repeat(64);
    assert.throws(()=>validatePythonReceipt(stale,options),/source call absent, substituted or stale/);
    assert.throws(()=>producePythonReceipt({...options,files:[...files,testFile]}),/execution failed/);
    put(testFile,prefix+`  Path(${JSON.stringify(path.join(f.root,files[0]))}).read_bytes()\n`);
    assert.throws(()=>producePythonReceipt(options),/source call absent/);
    put(testFile,prefix+"  self.assertTrue(True)\n def test_unrelated(self): self.assertEqual(receive_bundle(),5)\n");
    assert.throws(()=>producePythonReceipt({...options,files:[...files,testFile]}),/source call absent/,
      'a passing neighboring method cannot lend exact-call credit to the enrolled method');
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});

test('only the exact failed nightly method can publish a bounded failure kind',()=>{
  const file='tools/cloud-test/tests/test_nightly_suite.py';
  const id='_evidence_'+hash(file)+'.NightlySuite.test_every_nightly_node_test_passes_and_none_is_skipped';
  const inspect=(testFile,outcome)=>pythonPhaseDiagnostics({report:{outcomes:[outcome]}},{testFile,batch:0}).failedTests[0];
  const row={id,status:'failed',failureKind:'node-nonzero'};
  for(const failureKind of ['node-timeout','node-nonzero','tap-count-mismatch'])
    assert.equal(inspect(file,{...row,failureKind}).failureKind,failureKind);
  assert.equal(inspect(file,{...row,id:id+'-other'}).failureKind,undefined);
  assert.equal(inspect(file,{...row,status:'error'}).failureKind,undefined);
  assert.equal(inspect('tools/cloud-test/tests/test_other.py',row).failureKind,undefined);
  for(const failureKind of ['private-code', ['node-nonzero'], null, 7])
    assert.equal(inspect(file,{...row,failureKind}).failureKind,undefined);
});

test('nightly count-only and reporter-only changes select and execute the existing nightly suite (#2227 review)',async()=>{
  const {changedEvidencePaths}=await import('../../scripts/lib/testExecutionEvidence.mjs');
  const suite='tools/cloud-test/tests/test_nightly_suite.py';
  const count='tools/cloud-test/nightly/test-counts/record.count',reporter='tools/cloud-test/tests/nightly_test_counts.mjs';
  // Selection: each input routes only to the existing nightly suite, as a consumed input.
  assert.deepEqual(selectPythonContracts([count]),[{testFile:suite,sourceFiles:[count],batch:0}]);
  assert.deepEqual(selectPythonContracts([reporter]),[{testFile:suite,sourceFiles:[reporter],batch:0}]);
  // Exactly the count directory and the reporter: nothing nearby borrows the suite.
  for(const near of ['tools/cloud-test/nightly/test-counts/nested/record.count','tools/cloud-test/nightly/test-counts/record.txt',
    'tools/cloud-test/nightly/test-counts/Record.count','tools/cloud-test/nightly/record.count','tools/cloud-test/tests/nightly_test_counts.cjs'])
    assert.deepEqual(selectPythonContracts([near]),[],near);
  const f=fixture();
  try {
    const git=(...args)=>execFileSync('git',['-C',f.root,...args],{encoding:'utf8'}).trim();
    git('init','-q');git('config','user.email','fixture@example.test');git('config','user.name','Fixture');
    // The consumer reads the count file and the reporter bytes it hands to Node, as the real suite does.
    const consumer=`import unittest\nfrom pathlib import Path\nROOT=Path(__file__).resolve().parents[3]\nclass Counts(unittest.TestCase):\n def test_reads_counts_and_reporter(self):\n  self.assertEqual((ROOT/${JSON.stringify(count)}).read_text(), '11')\n  self.assertTrue((ROOT/${JSON.stringify(reporter)}).read_bytes())\n`;
    for(const [file,bytes] of [[count,'10'],[reporter,'export default async function* r(){}\n'],[suite,consumer]]) {
      fs.mkdirSync(path.dirname(path.join(f.root,file)),{recursive:true});fs.writeFileSync(path.join(f.root,file),bytes);
    }
    git('add','.');git('commit','-qm','baseline');
    const base=git('rev-parse','HEAD');
    // A count-only change: the changed-evidence gate sees it and the selected suite really executes and consumes it.
    fs.writeFileSync(path.join(f.root,count),'11');
    assert.deepEqual(changedEvidencePaths(f.root,base),[count]);
    const files=[count],options={root:f.root,base,provenance:f.provenance,files,environment:f.environment,runtimeOptions:realRuntimeOptions(f)};
    const receipt=producePythonReceipt({...options,batch:0,drain:()=>({status:'drained'})});
    assert.deepEqual([...validatePythonReceipt(receipt,options)],[count]);
    const changedScorer=path.join(f.root,'tools/cloud-test/nightly/hosted-nightly-report-cli.cjs');
    fs.writeFileSync(changedScorer,'module.exports={};\n');
    const mixed=changedEvidencePaths(f.root,base);
    assert.deepEqual(mixed,[count],'count plus source change still selects the single bound consumer');
    assert.deepEqual(selectPythonContracts(mixed),[{testFile:suite,sourceFiles:[count],batch:0}]);
    fs.rmSync(changedScorer);
    // A deleted count file is no longer an input to credit, but the nightly suite must check whether its removal was valid.
    fs.rmSync(path.join(f.root,count));
    assert.deepEqual(changedEvidencePaths(f.root,base),[suite]);
    assert.throws(()=>producePythonReceipt({...options,files:[suite],batch:0,drain:()=>({status:'drained'})}),/Python execution failed/);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});


test('nightly source-only changes require its whole executed suite, without claiming a source read',async()=>{
  const {changedEvidencePaths}=await import('../../scripts/lib/testExecutionEvidence.mjs');
  const suite='tools/cloud-test/tests/test_nightly_suite.py';
  const scorer='tools/cloud-test/nightly/hosted-nightly-report-cli.cjs';
  const rowMap='tools/cloud-test/nightly/coaching-row-allowlist.cjs';
  const reason='tools/cloud-test/nightly/hold-codes.cjs';
  const near='tools/cloud-test/nightly-lookalike/hosted-nightly-report-cli.cjs';
  const f=fixture();
  try {
    const git=(...args)=>execFileSync('git',['-C',f.root,...args],{encoding:'utf8'}).trim();
    git('init','-q');git('config','user.email','fixture@example.test');git('config','user.name','Fixture');
    const write=(file,bytes)=>{const target=path.join(f.root,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes);};
    // A miniature consumer executes the changed CommonJS source in a real Node subprocess. Production uses the pinned full nightly Node suite.
    const consumer=`import unittest, subprocess\nfrom pathlib import Path\nROOT=Path(__file__).resolve().parents[3]\nclass Nightly(unittest.TestCase):\n def test_runs_nightly(self):\n  actual=subprocess.run(['node','-p', 'require(' + repr(str(ROOT/${JSON.stringify(scorer)})) + ')()'],capture_output=True,text=True,check=True)\n  self.assertEqual(actual.stdout.strip(), 'pass')\n`;
    write(scorer,"module.exports=()=> 'pass';\n");write(rowMap,'module.exports={};\n');write(reason,'module.exports=[];\n');
    write(near,'module.exports={};\n');write(suite,consumer);
    git('add','.');git('commit','-qm','baseline');const base=git('rev-parse','HEAD');
    write(scorer,"module.exports=()=> 'fail';\n");
    const files=changedEvidencePaths(f.root,base);
    assert.deepEqual(files,[suite]);
    assert.deepEqual(selectPythonContracts(files),[{testFile:suite,consumerExecution:true,batch:0}]);
    const options={root:f.root,base,provenance:f.provenance,files,environment:f.environment,runtimeOptions:realRuntimeOptions(f)};
    assert.throws(()=>producePythonReceipt({...options,batch:0,drain:()=>({status:'drained'})}),/Python execution failed/);
    write(scorer,"module.exports=()=> 'pass'; // reviewed repair\n");
    const receipt=producePythonReceipt({...options,batch:0,drain:()=>({status:'drained'})});
    assert.deepEqual([...validatePythonReceipt(receipt,options)],[suite]);
    assert.deepEqual(receipt.tests[0].phase.report.sourceReads,[],'Node executes the changed module; no fabricated Python direct-read claim');
    git('checkout','--',scorer);
    for(const changed of [rowMap,reason]) {
      write(changed,'module.exports={changed:true};\n');
      assert.deepEqual(changedEvidencePaths(f.root,base),[suite],changed);
      git('checkout','--',changed);
    }
    fs.rmSync(path.join(f.root,reason));
    assert.deepEqual(changedEvidencePaths(f.root,base),[suite],'removed tracked module still requires full suite');
    git('checkout','--',reason);
    const newModule='tools/cloud-test/nightly/subdir/new-scorer.cjs';
    write(newModule,'module.exports=1;\n');
    assert.deepEqual(changedEvidencePaths(f.root,base),[suite],'untracked added module requires full suite');
    fs.rmSync(path.join(f.root,newModule));
    git('mv',rowMap,'tools/cloud-test/nightly/new-row-map.cjs');
    assert.deepEqual(changedEvidencePaths(f.root,base),[suite],'renamed tracked module still requires full suite');
    git('reset','-q','HEAD');git('checkout','--',rowMap);fs.rmSync(path.join(f.root,'tools/cloud-test/nightly/new-row-map.cjs'));
    write(near,'module.exports={unrelated:true};\n');
    assert.deepEqual(changedEvidencePaths(f.root,base),[],'similarly named sibling folder does not trigger the suite');
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});
