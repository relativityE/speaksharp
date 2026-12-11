"use strict";
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const SLOT = /^\d{4}-\d{2}-\d{2}T03:00:00Z$/;

/** Real atomic persistence for local/disposable qualification only. Ephemeral hosted runner disk is not standing authority. */
function openDisposableOccurrenceStore(dbFile) {
    if (typeof dbFile !== 'string' || !path.isAbsolute(dbFile)) throw new Error('disposable store requires an absolute local DB path');
    const db = new DatabaseSync(dbFile);
    try {
        db.exec(`
            PRAGMA busy_timeout=2000;
            CREATE TABLE IF NOT EXISTS occurrence_claim (
                repo TEXT NOT NULL,
                workflow TEXT NOT NULL,
                slot TEXT NOT NULL,
                PRIMARY KEY (repo, workflow, slot)
            ) STRICT;
        `);
        const insert = db.prepare('INSERT INTO occurrence_claim (repo,workflow,slot) VALUES (?,?,?) ON CONFLICT DO NOTHING');
        return {
            claimOccurrence(value) {
                const { repo, workflow, slot } = value ?? {};
                if (repo !== REPO || workflow !== WORKFLOW || typeof slot !== 'string' || !SLOT.test(slot) ||
                    !Number.isFinite(Date.parse(slot)) || new Date(slot).toISOString().replace('.000Z', 'Z') !== slot ||
                    Object.keys(value).sort().join(',') !== 'repo,slot,workflow') return false;
                // The SHA/run ID are deliberately not part of the key: redeploying cannot reopen the same night.
                return insert.run(repo, workflow, slot).changes === 1;
            },
            close() { db.close(); },
        };
    } catch (error) {
        db.close();
        throw error;
    }
}
module.exports = { openDisposableOccurrenceStore };
