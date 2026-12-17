/** Shared model-response verification. The caller owns consent and egress policy. */
/** The one cache the verified loaders write to. ModelManager's readiness probe reads the same name, so the two can never drift apart. */
export const VERIFIED_MODEL_CACHE = 'speaksharp-verified-model-v1';
export interface AssetResponsePin { url: string; sha256: string; bytes?: number }
const digest = async (bytes: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
    .map(n=>n.toString(16).padStart(2,'0')).join('');
/**
 * Reads a pinned body, reporting each increase in received bytes. The library sees nothing until the body is verified,
 * so without this a healthy long transfer looks like a stalled download (#2159). A body that grows past its pinned size
 * is cancelled at once; size and SHA-256 are still checked by the caller before anything is returned or cached.
 */
async function readReportingBytes(response: Response, pin: AssetResponsePin, onBytes: (loaded: number) => void): Promise<ArrayBuffer> {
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
            throw Error('MODEL_RESPONSE_INTEGRITY_FAILED');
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
/** `onBytes`, when given, receives each pinned request's URL and its increasing received byte count. */
export function createVerifiedAssetFetch(pins: readonly AssetResponsePin[], scopes: readonly string[],
    upstream: typeof fetch, storage: CacheStorage | undefined = typeof caches==='undefined'?undefined:caches,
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
        const cached=await storage?.match(url);
        const response=cached??await upstream(input,init);
        if(!response.ok)throw Error('MODEL_RESPONSE_FAILED');
        const body=onBytes?await readReportingBytes(response,pin,(loaded)=>onBytes(url,loaded)):await response.arrayBuffer();
        if((pin.bytes!==undefined&&body.byteLength!==pin.bytes)||await digest(body)!==pin.sha256)throw Error('MODEL_RESPONSE_INTEGRITY_FAILED');
        const headers=new Headers(response.headers);headers.delete('content-encoding');headers.set('content-length',String(body.byteLength));
        const verified=new Response(body,{status:response.status,statusText:response.statusText,headers});
        Object.defineProperty(verified,'url',{value:response.url||url});
        if(!cached && storage){const cache=await storage.open(VERIFIED_MODEL_CACHE);await cache.put(url,verified.clone());}
        return verified;
    };
}
/** Main-thread ownership restoration must not remove a newer load's guard. */
export function installVerifiedAssetFetch(pins: readonly AssetResponsePin[], scopes: readonly string[],
    onBytes?: (url: string, loaded: number) => void) {
    const previous=globalThis.fetch;
    const guarded=createVerifiedAssetFetch(pins,scopes,previous.bind(globalThis),undefined,onBytes);
    globalThis.fetch=guarded;
    return ()=>{if(globalThis.fetch===guarded)globalThis.fetch=previous;};
}
