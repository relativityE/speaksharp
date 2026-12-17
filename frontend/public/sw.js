/**
 * Cache self-hosted model assets from the app origin. The running Whisper worker
 * only requests local assets; the explicit legacy shared tokenizer URL mapping
 * remains for clients using that separate path.
 */

const MODEL_CACHE_NAME = 'whisper-models-v1';

// Map remote URLs to local paths
const URL_MAPPINGS = {
    'https://huggingface.co/openai/whisper-large-v2/raw/main/tokenizer.json': '/models/tokenizer.json',
};

self.addEventListener('install', (event) => {
    self.skipWaiting();
    console.log('[ServiceWorker] Installed');
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
    console.log('[ServiceWorker] Activated');
});

self.addEventListener('fetch', (event) => {
    const url = event.request.url;
    const path = new URL(url).pathname;

    // 1. Check if this is a remote model URL we should intercept
    const isRemoteModel = Boolean(URL_MAPPINGS[url]);

    // 2. Check if this is a local request to our model directory
    const isRetiredTiny = path.startsWith('/models/whisper-tiny.en/') || path === '/models/tiny-q8g16.bin';
    const isLocalModelRequest = !isRetiredTiny && path.startsWith('/models/') && (
        path.endsWith('.bin') ||
        path.endsWith('.json') ||
        path.endsWith('.onnx') ||
        path.endsWith('.txt')
    );

    // 3. Bypass for internal SW fetches to avoid infinite recursion
    const isInternalFetch = url.includes('sw-internal=true');

    if ((isRemoteModel || isLocalModelRequest) && !isInternalFetch) {
        const localPath = isRemoteModel ? (URL_MAPPINGS[url] || '/models/tokenizer.json') : path;
        console.log(`[ServiceWorker] 🔍 Intercepting: ${url} -> ${localPath}`);

        event.respondWith(
            caches.open(MODEL_CACHE_NAME).then(async (cache) => {
                const cachedResponse = await cache.match(localPath);
                if (cachedResponse) {
                    console.log(`[ServiceWorker] ✅ Serving from cache: ${localPath}`);
                    return cachedResponse;
                }

                console.log(`[ServiceWorker] ❌ Cache miss. Fetching from network: ${localPath}`);
                try {
                    // Add bypass param to avoid re-interception
                    const bypassUrl = `${localPath}${localPath.includes('?') ? '&' : '?'}sw-internal=true`;
                    const response = await fetch(bypassUrl);

                    if (!response.ok) {
                        if (isRemoteModel) {
                            console.warn(`[ServiceWorker] Local ${localPath} failed, falling back to remote CDN: ${url}`);
                            return fetch(event.request);
                        }
                        return response;
                    }

                    console.log(`[ServiceWorker] 💾 Caching and serving: ${localPath}`);
                    cache.put(localPath, response.clone());
                    return response;
                } catch (err) {
                    console.error(`[ServiceWorker] Fetch error for ${localPath}:`, err);
                    if (isRemoteModel) return fetch(event.request);
                    throw err;
                }
            })
        );
    }
});
