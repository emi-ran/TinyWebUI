import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Store } from '../server/store/index.ts';
import { DEFAULTS } from '../server/config/config.ts';
import { createLibrary } from '../server/files/library.ts';

test('page images obey quota, remain referenced and are removed with the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-page-image-'));
  const store = new Store(':memory:');
  const config = { ...DEFAULTS, storageQuotaMb: 0.00002 };
  const library = createLibrary({ store, dbPath: join(dir, 'db'), config: () => config });
  try {
    const file = await library.save(Readable.from(['pdf']), { projectId: null, name: 'a.pdf', mime: 'application/pdf', kind: 'pdf', source: 'upload' }, null);
    store.files.upsertPage(file.id, { page: 1, status: 'needs_read' }, null);
    await library.savePageImage(Readable.from(['page image']), file.id, 1, null);
    const hash = store.files.getPage(file.id, 1, null)?.image_hash;
    assert.ok(hash);
    await library.sweep();
    assert.ok(store.files.blob(hash));
    await assert.rejects(library.savePageImage(Readable.from(['a very large image']), file.id, 1, null), /quota/);
    assert.equal(store.files.getPage(file.id, 1, null)?.image_hash, hash);
    await library.remove(file.id, null);
    assert.equal(store.files.blob(hash), null);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
