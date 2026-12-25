/** Shared model-response verification. The caller owns consent and egress policy. */
/** The one cache the verified loaders write to. ModelManager's readiness probe reads the same name, so the two can never drift apart. */
export const VERIFIED_MODEL_CACHE = 'speaksharp-verified-model-v1';
/** The one cache the built-in v2 model's files live in. The library reads and writes it only through the loader below. */
export const LIBRARY_MODEL_CACHE = 'transformers-cache';
export interface AssetResponsePin { url: string; sha256: string; bytes?: number }
const digest = async (bytes: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
    .map(n=>n.toString(16).padStart(2,'0')).join('');
const matchesPin = async (body: ArrayBuffer, pin: AssetResponsePin) =>
    (pin.bytes===undefined||body.byteLength===pin.bytes) && await digest(body)===pin.sha256;
/**
 * Reads a pinned body, reporting each increase in received bytes. The library sees nothing until the body is verified,
 * so without this a healthy long transfer looks like a stalled download (#2159). A body that grows past its pinned size
 * is cancelled at once and returned as null; size and SHA-256 are still checked by the caller before anything is returned or cached.
 */
async function readReportingBytes(response: Response, pin: AssetResponsePin, onBytes: (loaded: number) => void): Promise<ArrayBuffer | null> {
    if (!response.body) return response.arrayBuffer();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        if (pin.bytes !== undefined && loaded + value.byteLength > pin.bytes) {
            await reader.cancel().catch(() => undefined);
            return null;
        }
        chunks.push(value);
        loaded += value.byteLength;
        onBytes(loaded);
    }
    const body = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    return body.buffer;
}
/**
 * `onBytes`, when given, receives each pinned request's URL and its increasing received byte count.
 * `storage` null: the caller stores the files and reads a 404 itself, as "no such file". Any other failed status is refused here:
 * the library would read its body as the file.
 */
export function createVerifiedAssetFetch(pins: readonly AssetResponsePin[], scopes: readonly string[],
    upstream: typeof fetch, storage: CacheStorage | null | undefined = typeof caches==='undefined'?undefined:caches,
    onBytes?: (url: string, loaded: number) => void): typeof fetch {
    const inventory = new Map(pins.map(pin=>[pin.url,pin]));
    if(!pins.length || inventory.size!==pins.length || pins.some(p=>!/^[a-f0-9]{64}$/.test(p.sha256))) throw Error('MODEL_RESPONSE_PINS_INVALID');
    return async (input: RequestInfo | URL, init?: RequestInit) => {
        const raw=input instanceof Request?input.url:input.toString();
        const url=new URL(raw,globalThis.location?.href).href;
        const pin=inventory.get(url);
        if(!pin){
            if(scopes.some(prefix=>url.startsWith(prefix))) throw Error('UNPINNED_MODEL_RESPONSE');
            return upstream(input,init);
        }
        if((init?.method??(input instanceof Request?input.method:'GET'))!=='GET')throw Error('MODEL_RESPONSE_METHOD_UNSUPPORTED');
        // Re-verify cached responses as well; never fall through to network after a corrupt cache hit.
        const cached=await storage?.match(url,{cacheName:VERIFIED_MODEL_CACHE});
        const response=cached??await upstream(input,init);
        if(!response.ok){if(storage===null&&response.status===404)return response; throw Error('MODEL_RESPONSE_FAILED');}
        const body=onBytes?await readReportingBytes(response,pin,(loaded)=>onBytes(url,loaded)):await response.arrayBuffer();
        if(!body||!await matchesPin(body,pin)){
            // CR-8: this attempt still fails, but the damaged copy goes, so the next one can fetch a clean file.
            if(cached&&storage)try{await(await storage.open(VERIFIED_MODEL_CACHE)).delete(url);}catch{/* Refused storage keeps the copy; it is refused again. */}
            throw Error('MODEL_RESPONSE_INTEGRITY_FAILED');
        }
        const headers=new Headers(response.headers);headers.delete('content-encoding');headers.set('content-length',String(body.byteLength));
        const verified=new Response(body,{status:response.status,statusText:response.statusText,headers});
        Object.defineProperty(verified,'url',{value:response.url||url});
        if(!cached && storage){const cache=await storage.open(VERIFIED_MODEL_CACHE);await cache.put(url,verified.clone());}
        return verified;
    };
}
/** What the library needs to load one model from checked bytes only: its download function and its cache. */
export interface VerifiedLibraryLoader {
    fetch: typeof fetch;
    cache: { match(key: string): Promise<Response | undefined>; put(key: string, response: Response): Promise<void> };
    /** The first file refused, or null. The library reports any failed model as an unsupported one, so the reason is kept here. */
    refusal(): unknown;
}
/**
 * CR-1: the library reuses whatever is stored under a file's URL, so one wrong response would fail every later load.
 * Every stored or downloaded body is checked against its pin, and the bytes that were checked are the bytes handed over.
 * A stored copy that is damaged or unreadable fails this load and is removed, so the next try downloads just that file.
 * Storage that refuses to open is an ordinary miss: the file is downloaded and checked.
 */
export function createVerifiedLibraryLoader(pins: readonly AssetResponsePin[], scopes: readonly string[], upstream: typeof fetch,
    onBytes?: (url: string, loaded: number) => void,
    storage: CacheStorage | undefined = typeof caches==='undefined'?undefined:caches): VerifiedLibraryLoader {
    const inventory = new Map(pins.map(pin=>[pin.url,pin]));
    const pinFor = (key: string) => inventory.get(new URL(key,globalThis.location?.href).href);
    const download = createVerifiedAssetFetch(pins,scopes,upstream,null,onBytes);
    let refused: unknown = null;
    // The library treats a thrown read as "no such file" and carries on without an optional one. A body that fails cannot be skipped.
    const failedBody = (error: unknown) => {
        refused??=error;
        return new Response(new ReadableStream({ start: controller => controller.error(error) }), { headers: { 'content-length': '0' } });
    };
    return {
        refusal: () => refused,
        fetch: async (input, init) => {
            try { return await download(input,init); }
            catch (error) { if(pinFor(input instanceof Request?input.url:input.toString()))return failedBody(error); throw error; }
        },
        cache: {
            async match(key) {
                const pin=pinFor(key);
                if(!pin)return undefined;
                let cache: Cache | undefined, stored: Response | undefined;
                try { cache=await storage?.open(LIBRARY_MODEL_CACHE); stored=await cache?.match(pin.url); } catch { return undefined; }
                if(!stored)return undefined;
                const body=await stored.arrayBuffer().catch(()=>null);
                try {
                    if(body&&await matchesPin(body,pin)){
                        const headers=new Headers(stored.headers);headers.delete('content-encoding');headers.set('content-length',String(body.byteLength));
                        return new Response(body,{headers});
                    }
                } catch (error) { return failedBody(error); /* It could not be checked, so it is not proven damaged: not used, not removed. */ }
                await cache!.delete(pin.url).catch(()=>undefined);
                return failedBody(Error('MODEL_RESPONSE_INTEGRITY_FAILED'));
            },
            async put(key, response) {
                const pin=pinFor(key);
                if(pin&&storage)await(await storage.open(LIBRARY_MODEL_CACHE)).put(pin.url,response);
            },
        },
    };
}
/** Replaces the global fetch until released. A newer load's guard is never removed, and a released guard left under it only passes through. */
function installFetch(make: (previous: typeof fetch) => typeof fetch) {
    const previous=globalThis.fetch,upstream=previous.bind(globalThis),inner=make(upstream);
    let released=false;
    const guarded: typeof fetch=(input,init)=>(released?upstream:inner)(input,init);
    globalThis.fetch=guarded;
    return ()=>{released=true;if(globalThis.fetch===guarded)globalThis.fetch=previous;};
}
export const installVerifiedAssetFetch = (pins: readonly AssetResponsePin[], scopes: readonly string[],
    onBytes?: (url: string, loaded: number) => void) =>
    installFetch(upstream=>createVerifiedAssetFetch(pins,scopes,upstream,undefined,onBytes));
/** The same loader for the page itself, where the browser has no worker. */
export function installVerifiedLibraryLoader(pins: readonly AssetResponsePin[], scopes: readonly string[],
    onBytes?: (url: string, loaded: number) => void) {
    let loader!: VerifiedLibraryLoader;
    const release=installFetch(upstream=>(loader=createVerifiedLibraryLoader(pins,scopes,upstream,onBytes)).fetch);
    return { cache: loader.cache, refusal: loader.refusal, release };
}
