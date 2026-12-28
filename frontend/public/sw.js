/** Cache self-hosted model assets from the app origin. The app only requests local model files. */

const MODEL_CACHE_NAME = 'whisper-models-v1';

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

    // 1. Check if this is a local request to our model directory
    const isRetiredTiny = path.startsWith('/models/whisper-tiny.en/') || path === '/models/tiny-q8g16.bin';
    const isLocalModelRequest = !isRetiredTiny && path.startsWith('/models/') && (
        path.endsWith('.bin') ||
        path.endsWith('.json') ||
        path.endsWith('.onnx') ||
        path.endsWith('.txt')
    );

    // 2. Bypass for internal SW fetches to avoid infinite recursion
    const isInternalFetch = url.includes('sw-internal=true');

    if (isLocalModelRequest && !isInternalFetch) {
        const localPath = path;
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

                    if (!response.ok) return response;

                    console.log(`[ServiceWorker] 💾 Caching and serving: ${localPath}`);
                    cache.put(localPath, response.clone());
                    return response;
                } catch (err) {
                    console.error(`[ServiceWorker] Fetch error for ${localPath}:`, err);
                    throw err;
                }
            })
        );
    }
});
