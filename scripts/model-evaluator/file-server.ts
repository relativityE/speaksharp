import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Serves the named files, and nothing else, to this computer only. A model handed to Chrome whole through Playwright closes the
 * browser (seen at 90 MB and 244 MB), so the page's own request is sent here and the file is streamed.
 */
export async function serveFiles(files: ReadonlyMap<string, { file: string; bytes: number }>): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const found = files.get(new URL(request.url ?? '/', 'http://localhost').pathname);
    if (!found) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': found.bytes });
    createReadStream(found.file).on('error', () => response.destroy()).pipe(response);
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
}
