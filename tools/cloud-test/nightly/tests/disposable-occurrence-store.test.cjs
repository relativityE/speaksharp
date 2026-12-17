"use strict";
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openDisposableOccurrenceStore } = require('../disposable-occurrence-store.cjs');
const attempt = {repo:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',slot:'2026-12-11T03:00:00Z'};

function sqliteFixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'nightly-occurrence-sql-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    return path.join(dir,'occurrence.sqlite');
}
test('actual SQLite survives process exit and atomically gives only one of six competing runners the slot', async t => {
    const dbFile = sqliteFixture(t);
    const module = require.resolve('../disposable-occurrence-store.cjs');
    const claim = () => new Promise((resolve,reject) => {
        const script = `const s=require(${JSON.stringify(module)}).openDisposableOccurrenceStore(process.argv[1]);
            try {process.stdout.write(String(s.claimOccurrence(JSON.parse(process.argv[2]))));} finally {s.close();}`;
        const child = spawn(process.execPath,['-e',script,dbFile,JSON.stringify(attempt)],{stdio:['ignore','pipe','pipe']});
        let out = '', err='';
        child.stdout.on('data',d=>out+=d); child.stderr.on('data',d=>err+=d);
        child.once('error',reject);
        child.once('close', code => code === 0 ? resolve(out) : reject(new Error(err)));
    });
    const results = await Promise.all(Array.from({length:6},claim));
    assert.equal(results.filter(x=>x==='true').length,1);
    assert.equal(await claim(),'false');
    const store = openDisposableOccurrenceStore(dbFile);
    t.after(()=>store.close());
    assert.equal(store.claimOccurrence({...attempt,slot:'2026-12-12T03:00:00Z'}),true);
});
test('foreign workflow, date rollover, unapproved cadence and widened claim cannot create records', t => {
    const store = openDisposableOccurrenceStore(sqliteFixture(t));
    t.after(()=>store.close());
    for (const edit of [{repo:'elsewhere/speaksharp'},{workflow:'.github/workflows/cloud-test-live.yml'},
        {slot:'2026-02-30T03:00:00Z'},{slot:'2026-12-11T04:00:00Z'},{sha:'a'.repeat(40)}]) {
        assert.equal(store.claimOccurrence({...attempt,...edit}),false);
    }
    assert.equal(store.claimOccurrence(attempt),true);
});
