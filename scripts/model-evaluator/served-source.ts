import type { Page } from 'playwright';
import { assertServedRelease, servedSourceFiles, sha256, viteRawSource, type SourceBinding } from './source-binding';

/** The page really is this checkout: same release, and every served source file has the bytes on disk. Returns how many were checked. */
export async function verifyServedSource(page: Page, baseUrl: string, source: SourceBinding): Promise<{ release: unknown; files: number }> {
  const release = await page.evaluate(() => (window as unknown as { __APP_RELEASE__?: string }).__APP_RELEASE__ ?? null);
  assertServedRelease(source, release);
  const files = servedSourceFiles(source);
  if (!files.length) throw new Error('served_source_inventory_empty');
  for (let offset = 0; offset < files.length; offset += 16) {
    await Promise.all(files.slice(offset, offset + 16).map(async (file) => {
      const response = await page.request.get(new URL(`/${file.path.slice('frontend/'.length)}?raw&import`, baseUrl).toString());
      if (!response.ok() || sha256(viteRawSource(await response.text())) !== file.sha256) throw new Error(`served_source_mismatch:${file.path}`);
    }));
  }
  return { release, files: files.length };
}
