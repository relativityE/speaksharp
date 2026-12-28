import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PR = fs.readFileSync(path.join(ROOT, 'product_release/PRODUCT_REQUIREMENTS.md'), 'utf8');

describe('#1367 reconciled product claims', () => {
  it('keeps audio transcription, transcript persistence and later text processing distinct', () => {
    expect(PR).toMatch(/audio/i);
    expect(PR).toMatch(/transcript/i);
    expect(PR, 'must not claim a blanket on-device boundary').not.toMatch(
      /nothing (you say |)(ever |)leaves your device/i,
    );
  });

  it('does not describe Personal Progress as unbuilt in the canonical set', () => {
    const offenders: string[] = [];
    for (const name of ['PRODUCT_REQUIREMENTS.md', 'PROGRESS_AND_NEXT_ACTION.md', 'ROADMAP.md']) {
      const text = fs.readFileSync(path.join(ROOT, 'product_release', name), 'utf8');
      for (const line of text.split('\n')) {
        if (/personal progress/i.test(line) && /\b(not built|unbuilt|not implemented|backlog only)\b/i.test(line)) {
          offenders.push(`${name}: ${line.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('carries the unvalidated-economics limitation into the product requirements', () => {
    expect(PR).toMatch(/not validated with users|no user research/i);
  });
});
