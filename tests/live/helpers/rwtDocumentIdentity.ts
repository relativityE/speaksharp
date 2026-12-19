/**
 * #1593 (Sam, #1662 RETURNs on 2cab5b0c / 65dd8b8f) — WHICH DOCUMENT OF A PAGE SENT EACH EVENT, and from when that
 * document existed, both stated by the browser on the page's own CDP session.
 *
 * Neither navigation timing nor the harness's clock can establish an event's document: Playwright's `framenavigated` fires
 * for same-document changes too, URL equality proves nothing, and a host callback's arrival time is not the browser's
 * capture boundary. Chromium states it directly (verified locally on Playwright's Chromium):
 * - `Network.requestWillBeSent` carries the `loaderId` of the document that sent the request — page fetches, a request
 *   after a same-document hash change and the `pagehide` beacon each carry their own document's loader;
 * - `Page.frameNavigated` carries the main frame's committed `loaderId`, after the replaced document's beacon on the session;
 * - `Page.lifecycleEvent` `init` marks the new document's start on the browser's monotonic clock, and every
 *   `requestWillBeSent` pairs that clock with wall time — so the document's start is known on the SAME clock the page's own
 *   event timestamps use. The replaced document's `pagehide` capture fell before it; the new document's first capture after.
 *
 * Each decoded PostHog request is joined to the browser's record of it by exact URL and body bytes, a CANDIDATE match:
 * exactly one record and one decoded request for a key settle it; a second record or request for the same key at any time
 * makes the key a conflict (HOLD), never a first-come pairing. A settled request belongs to its loader's document, whose
 * start (`committedAt`, browser wall clock) still gates each event's boot binding — so an earlier boot's queued events
 * flushed by a later document can neither claim its boot slot nor suppress its fatal. A request the browser sent from a
 * document the page had already left is `replaced`: proven old-document evidence, excluded by the watchdog. Both facts come
 * from one CDP session, which delivers the target's Network and Page events in the order the browser emitted them.
 *
 * Everything else stays unattributed and the page cannot finish clean: no CDP source, a refused enable, a lost or crashed
 * session, a body the browser would not expose, a loader the page never committed or whose start is unknown, or a worker's
 * request (empty loader). Only the FIRST session given for a page is its authority; a later one is ignored.
 */
import { createHash } from 'node:crypto';
import type { CDPSession, Page } from '@playwright/test';

/** Which document an event belongs to. `replaced`: proven to come from a document the page had already left. */
export interface DocumentRef {
    resolved: boolean;
    ambiguous: boolean;
    replaced: boolean;
    generation: number;
    /** The document's start on the browser's wall clock (ms): no event captured before it can bind its boot. */
    committedAt: number;
}

/** The part of a Playwright `CDPSession` the provenance source needs. */
export type DocumentCdpSession = Pick<CDPSession, 'on' | 'send'>;

interface CdpRequestWillBeSent {
    requestId: string;
    loaderId: string;
    timestamp: number;
    wallTime: number;
    request: { url: string; method: string; hasPostData?: boolean; postDataEntries?: { bytes?: string }[] };
}
interface CdpFrameNavigated { frame: { id: string; parentId?: string; loaderId: string } }
interface CdpLifecycleEvent { frameId: string; loaderId: string; name: string; timestamp: number }
interface CdpPausedRequest {
    requestId: string;
    networkId?: string;
    request: CdpRequestWillBeSent['request'];
}

/** The largest hidden body the tap will decode: PostHog batches are far smaller, and a larger one stays unread. */
export const STATED_BODY_MAX_BYTES = 1024 * 1024;
/** The most hidden bytes one page may have waiting to be read; a body that does not fit is not kept and stays unread. */
export const STATED_PAGE_MAX_BYTES = 4 * STATED_BODY_MAX_BYTES;

/** A PostHog control POST (feature flags): it never carries events. */
export const isPosthogControl = (pathname: string): boolean => /^\/(flags|decide)\/?$/i.test(pathname);

/** How a POST ended, as the browser reported it: the response status once the load finished, or the failure text. */
export type StatedEnd = { status: number | null } | { failure: string | null };

/** One POST as the browser itself recorded it. Its bytes and its end are both bound by the browser's own request id. */
export class StatedPost {
    body: Buffer | null = null;
    status: number | null = null;
    private ended: StatedEnd | null = null;
    private readonly sinks: ((end: StatedEnd) => void)[] = [];
    end(end: StatedEnd): void {
        if (this.ended) return;
        this.ended = end;
        for (const sink of this.sinks) sink(end);
    }
    onEnd(sink: (end: StatedEnd) => void): void {
        if (this.ended) sink(this.ended); else this.sinks.push(sink);
    }
}
type StatedReader = (body: Buffer, post: StatedPost) => void;

const POSTHOG_HOST = /posthog\.com$/i;

export const isPosthogPost = (url: string, method: string): boolean => {
    if (method !== 'POST') return false;
    try { return POSTHOG_HOST.test(new URL(url).host); } catch { return false; }
};

const keyOf = (url: string, body: Buffer): string => `${url}\n${createHash('sha256').update(body).digest('hex')}`;

const unresolvedRef = (ambiguous: boolean): DocumentRef =>
    ({ resolved: false, ambiguous, replaced: false, generation: Number.NaN, committedAt: Number.NaN });

/** Who sent a request, frozen when the browser reported it — including the browser's monotonic→wall mapping then (ms). */
export interface BrowserRecord { loaderId: string; known: boolean; replaced: boolean; offsetMs: number | null }

export class DocumentProvenance {
    /** A CDP source was given for the page. */
    attached = false;
    /** The source answered every enable and the frame tree: requests from now on carry provenance. */
    live = false;
    /** The source was lost (detached or crashed while the page was open). */
    lost = false;
    /** The page closed normally: its source ended with it. */
    ended = false;
    /**
     * J5.c (rehearsal run 47447341407): CDP reported the session detached while Playwright still said the page was open.
     * Inside a close the journey PLANNED (`planClose`), a planned close can report in that order, so the detach is not yet
     * a loss: it stays unproven until the page's own `close` ends the source normally. With no close, the page is never
     * proven (HOLD); a crash still makes it lost. Outside a planned-close window, an open-page detach is a loss, as before
     * (Sam, review of #2072 at 4f6633ea: a later ordinary close must never launder an unrelated detach).
     */
    private detachPending = false;
    private closePlanned = false;

    /** The journey is about to close this page itself: only now may a detach that precedes the close await it. */
    planClose(): void { this.closePlanned = true; }
    /** Keys with more than one browser record or decoded request: no pairing is proven. */
    conflicts = 0;
    private mainFrameId: string | null = null;
    private current: string | null = null;
    private readonly loaders = new Map<string, { generation: number; initMono: number | null }>();
    /** Browser wall-clock ms minus monotonic ms, from the latest request record (frozen into each record when reported). */
    private offsetMs: number | null = null;
    private readonly records = new Map<string, BrowserRecord[]>();
    private readonly refs = new Map<string, DocumentRef[]>();
    private readonly conflicted = new Set<string>();
    /**
     * #1593 Case 15 follow-up (Sam 1792503928): keys whose single request and single record are paired, waiting only for
     * their committed loader's `init` start. The start used to be required at the moment of joining, so a browser that
     * stated `init` after the commit and after the page's first requests left those requests ambiguous for good.
     */
    private readonly awaitingStart = new Map<string, Set<string>>();
    private pendingContinuations = 0;

    /** Whether everything this page sent can be attributed: a live source that was never lost. */
    get proven(): boolean {
        return this.live && !this.lost && !this.detachPending && this.pendingContinuations === 0;
    }

    /** Terminal acceptance cannot outrun a continuation the browser has not acknowledged. */
    beginContinuation(): void { this.pendingContinuations += 1; }
    settleContinuation(ok: boolean): void {
        this.pendingContinuations -= 1;
        if (!ok || this.ended) this.onSourceGone(false);
    }

    /** Decoded requests whose document is not proven (waiting, conflicted, or never joinable). */
    get unattributed(): number {
        let n = 0;
        for (const refs of this.refs.values()) for (const ref of refs) if (!ref.resolved) n += 1;
        return n + this.detachedRefs;
    }

    private detachedRefs = 0;

    /** The reference for one decoded page request; it settles when the browser's own record of the request is joined. */
    refFor(url: string, body: Buffer): DocumentRef {
        if (!this.attached || this.lost || this.ended || this.detachPending) { this.detachedRefs += 1; return unresolvedRef(true); }
        const key = keyOf(url, body);
        const ref = unresolvedRef(false);
        this.refs.set(key, [...(this.refs.get(key) ?? []), ref]);
        this.join(key);
        return ref;
    }

    /** Per exact URL: the POSTs Playwright reported, the POSTs the browser recorded, and the one body waiting. Memory-only. */
    private readonly hidden = new Map<string, { seen: Set<object>; records: number; post: StatedPost | null; read: boolean; readers: StatedReader[] }>();
    private readonly held = new Set<StatedPost>();
    private hiddenAt(url: string) {
        let entry = this.hidden.get(url);
        if (!entry) { entry = { seen: new Set(), records: 0, post: null, read: false, readers: [] }; this.hidden.set(url, entry); }
        return entry;
    }
    private get sourceGone(): boolean { return this.lost || this.ended || this.detachPending; }

    /**
     * Nightly 50440189383: Playwright exposes no body for a Blob POST, while this session already holds its exact bytes.
     * Called for EVERY PostHog event POST the tap accepts, with `read` only when its body is hidden. `read` runs at most once
     * per URL, with the BROWSER's record: no stable id joins that record to a Playwright request, so nothing of the Playwright
     * request (its outcome above all) may be given to it. Returns false when this URL was already read: which of the two
     * requests was read is then unknown, so the caller may claim nothing about this one either.
     */
    onReported(request: object, url: string, read?: StatedReader): boolean {
        const entry = this.hiddenAt(url);
        const unclaimed = !entry.read;
        entry.seen.add(request);
        if (read) entry.readers.push(read);
        this.settleHidden(url);
        return unclaimed;
    }

    /** The browser recorded a POST to this URL, whether or not its bytes are ever stated. */
    onHiddenRecord(url: string): void { this.hiddenAt(url).records += 1; this.settleHidden(url); }

    /** Keeps a complete body until it is read, within the per-body and per-page bounds. */
    hold(post: StatedPost, body: Buffer): void {
        let waiting = 0;
        for (const other of this.held) waiting += other.body?.length ?? 0;
        if (this.sourceGone || body.length > STATED_BODY_MAX_BYTES || waiting + body.length > STATED_PAGE_MAX_BYTES) return;
        post.body = body;
        this.held.add(post);
    }
    drop(post: StatedPost | null): void {
        if (!post) return;
        post.body = null;
        this.held.delete(post);
    }

    /** A recorded POST whose bytes the browser hid from `requestWillBeSent` and stated at the pause. */
    onHiddenPost(url: string, post: StatedPost): void {
        this.hiddenAt(url).post = post;
        this.settleHidden(url);
    }

    /** The source ended or was lost: nothing held is read any more, so nothing is kept. */
    private releaseHidden(): void {
        for (const post of [...this.held]) this.drop(post);
        for (const entry of this.hidden.values()) { entry.post = null; entry.readers = []; }
    }

    private settleHidden(url: string): void {
        const entry = this.hiddenAt(url);
        if (entry.seen.size > 1 || entry.records > 1 || this.sourceGone) {
            this.drop(entry.post);
            entry.post = null; entry.readers = [];
            return;
        }
        const { post, readers } = entry;
        if (entry.seen.size !== 1 || entry.records !== 1 || !post?.body) return;
        entry.post = null; entry.readers = [];
        entry.read = readers.length > 0;
        for (const read of readers) read(post.body, post);
        this.drop(post);
    }

    setMainFrame(frameId: string): void {
        this.mainFrameId = frameId;
    }

    /** The main frame's committed document. */
    onCommitted(loaderId: string, frameId?: string): void {
        if (frameId && this.mainFrameId && frameId !== this.mainFrameId) return;
        if (!this.loaders.has(loaderId)) this.loaders.set(loaderId, { generation: this.loaders.size, initMono: null });
        this.current = loaderId;
    }

    /** `Page.lifecycleEvent` `init` of the main frame: the document's start on the browser's monotonic clock (seconds). */
    onInit(loaderId: string, frameId: string, monotonicS: number): void {
        if (this.mainFrameId && frameId !== this.mainFrameId) return;
        const known = this.loaders.get(loaderId);
        if (known) known.initMono = monotonicS * 1000;
        else this.loaders.set(loaderId, { generation: this.loaders.size, initMono: monotonicS * 1000 });
        // The start arrived after requests of this document were paired: settle them now. Each record's loader and
        // `replaced` fact stay as frozen when the browser reported it; only the document's stated start is filled in.
        // Nothing settles once the source is lost or ended (their references are already ambiguous).
        const waiting = this.awaitingStart.get(loaderId);
        this.awaitingStart.delete(loaderId);
        if (waiting && !this.lost && !this.ended) for (const key of waiting) this.join(key);
    }

    /** Any request record: pairs the browser's monotonic clock with its wall clock. */
    onClock(monotonicS: number, wallS: number): void {
        this.offsetMs = wallS * 1000 - monotonicS * 1000;
    }

    /**
     * Who sent a request, frozen at the moment the browser REPORTED it: its loader, and whether the page had already left
     * that document then. Sam, #1662 RETURN on a81fbb97: a body fetched later attaches to this record unchanged — a
     * commit that happens while the bytes are fetched never reinterprets the request's origin.
     */
    classify(loaderId: string): BrowserRecord {
        const known = loaderId !== '' && this.loaders.has(loaderId);
        // Sam, #1662 RETURN on 45c57909: the clock mapping is frozen with the origin, so a pairing that changes while
        // the body is fetched cannot move the document's start under an already-reported request.
        return { loaderId, known, replaced: known && loaderId !== this.current, offsetMs: this.offsetMs };
    }

    /** The browser's record of a PostHog request, classified when the browser reported it. */
    onRecord(url: string, body: Buffer, record: BrowserRecord): void { this.onKeyedRecord(keyOf(url, body), record); }

    /** The same, for a paused body already reduced to its key: the bytes themselves are not kept for this join. */
    onKeyedRecord(key: string, record: BrowserRecord): void {
        if (this.lost || this.detachPending) return;
        this.records.set(key, [...(this.records.get(key) ?? []), record]);
        this.join(key);
    }

    /** The source is gone. A closed page ends it normally; otherwise provenance is lost. Unjoined requests stay unattributed. */
    onSourceGone(pageClosed: boolean): void {
        if (pageClosed) { this.ended = true; this.detachPending = false; if (this.pendingContinuations > 0) this.lost = true; }
        else this.lost = true;
        this.releaseHidden();
        for (const refs of this.refs.values()) for (const ref of refs) if (!ref.resolved) ref.ambiguous = true;
    }

    /** The CDP session detached. Already closed: a normal end. Open in a planned close: unproven until `close`. Else: lost. */
    onDetached(pageClosed: boolean): void {
        if (pageClosed) { this.onSourceGone(true); return; }
        if (!this.closePlanned) { this.onSourceGone(false); return; }
        this.detachPending = true;
        this.releaseHidden();
        for (const refs of this.refs.values()) for (const ref of refs) if (!ref.resolved) ref.ambiguous = true;
    }

    private join(key: string): void {
        const refs = this.refs.get(key) ?? [];
        const records = this.records.get(key) ?? [];
        if (refs.length > 1 || records.length > 1) {
            // A candidate match is not a proven pairing: every request for this key loses its document, now and later.
            if (!this.conflicted.has(key)) { this.conflicted.add(key); this.conflicts += 1; }
            for (const ref of refs) Object.assign(ref, unresolvedRef(true));
            return;
        }
        if (refs.length === 1 && records.length === 1) this.settle(refs[0], records[0], key);
    }

    private settle(ref: DocumentRef, record: BrowserRecord, key: string): void {
        const loader = record.known ? this.loaders.get(record.loaderId) : undefined;
        if (loader && loader.initMono == null && record.offsetMs !== null) {
            // A committed document whose start is not stated YET: wait for its `init` (still unresolved, so the page
            // cannot finish clean while it waits). A start that never arrives leaves it unattributed.
            const keys = this.awaitingStart.get(record.loaderId) ?? new Set<string>();
            keys.add(key);
            this.awaitingStart.set(record.loaderId, keys);
            return;
        }
        const start = loader?.initMono != null && record.offsetMs !== null ? loader.initMono + record.offsetMs : null;
        if (!loader || start === null) { ref.ambiguous = true; return; }
        Object.assign(ref, { resolved: true, ambiguous: false, replaced: record.replaced, generation: loader.generation, committedAt: start });
    }
}

const sources = new WeakMap<object, DocumentProvenance>();

const bodyOf = (entries: { bytes?: string }[] | undefined): Buffer =>
    Buffer.concat((entries ?? []).map((e) => Buffer.from(e.bytes ?? '', 'base64')));

/**
 * Proven document provenance for a page, for the page's lifetime, from its CDP session. Idempotent; resolves once the
 * source is live. Callers await it BEFORE the page's first navigation (the RWT fixture does, through `applyRwtIdentity`).
 */
export async function trackDocuments(page: Page, cdp: DocumentCdpSession): Promise<void> {
    const provenance = documentTrackerOf(page);
    if (provenance.attached) return;
    provenance.attached = true;
    const closed = () => { try { return page.isClosed(); } catch { return false; } };
    cdp.on('Page.frameNavigated', ((e: CdpFrameNavigated) => { if (!e.frame.parentId) provenance.onCommitted(e.frame.loaderId, e.frame.id); }) as never);
    cdp.on('Page.lifecycleEvent', ((e: CdpLifecycleEvent) => { if (e.name === 'init') provenance.onInit(e.loaderId, e.frameId, e.timestamp); }) as never);
    // Chromium 143's Network.getRequestPostData corrupts binary Blob payloads.
    // Fetch exposes exact postDataEntries bytes and a browser-native networkId.
    // Freeze the loader/clock on Network's event, never when a paused body arrives.
    const networkPosts = new Map<string, { url: string; record: BrowserRecord; inlineKey?: string }>();
    const pausedPosts = new Map<string, { url: string; key: string }>();
    const posts = new Map<string, StatedPost>();
    const postOf = (id: string): StatedPost => { const post = posts.get(id) ?? new StatedPost(); posts.set(id, post); return post; };
    const seenNetwork = new Set<string>(), seenPaused = new Set<string>();
    const pair = (id: string) => {
        const network = networkPosts.get(id), paused = pausedPosts.get(id);
        if (!network || !paused) return;
        networkPosts.delete(id); pausedPosts.delete(id);
        if (network.url !== paused.url) { provenance.onSourceGone(false); return; }
        if (network.inlineKey) {
            provenance.drop(postOf(id)); // Playwright exposes this body itself.
            if (network.inlineKey !== paused.key) provenance.onSourceGone(false);
        } else {
            provenance.onKeyedRecord(paused.key, network.record);
            provenance.onHiddenPost(network.url, postOf(id));
        }
    };
    cdp.on('Network.requestWillBeSent', ((e: CdpRequestWillBeSent) => {
        provenance.onClock(e.timestamp, e.wallTime);
        if (!isPosthogPost(e.request.url, e.request.method)) return;
        const record = provenance.classify(e.loaderId), inline = bodyOf(e.request.postDataEntries);
        if (inline.length) provenance.onRecord(e.request.url, inline, record);
        if (seenNetwork.has(e.requestId)) { if (!inline.length) provenance.onSourceGone(false); return; }
        seenNetwork.add(e.requestId);
        provenance.onHiddenRecord(e.request.url);
        networkPosts.set(e.requestId, { url: e.request.url, record, ...(inline.length ? { inlineKey: keyOf(e.request.url, inline) } : {}) });
        pair(e.requestId);
    }) as never);
    cdp.on('Network.responseReceived', ((e: { requestId: string; response: { status: number } }) => {
        if (seenNetwork.has(e.requestId)) postOf(e.requestId).status = e.response.status;
    }) as never);
    cdp.on('Network.loadingFinished', ((e: { requestId: string }) => {
        if (seenNetwork.has(e.requestId)) { const post = postOf(e.requestId); post.end({ status: post.status }); }
    }) as never);
    cdp.on('Network.loadingFailed', ((e: { requestId: string; errorText?: string }) => {
        if (seenNetwork.has(e.requestId)) postOf(e.requestId).end({ failure: e.errorText ?? null });
    }) as never);
    cdp.on('Fetch.requestPaused', ((e: CdpPausedRequest) => {
        provenance.beginContinuation();
        // The request continues FIRST: nothing below (copying, hashing, decoding) may hold up what the page sent.
        // Do not fulfill, rewrite headers/body or retry. Cooperates with Playwright's own route handler.
        try {
            void cdp.send('Fetch.continueRequest', { requestId: e.requestId }).then(
                () => provenance.settleContinuation(true), () => provenance.settleContinuation(false),
            );
        } catch { provenance.settleContinuation(false); }
        if (!isPosthogPost(e.request.url, e.request.method) || !e.networkId) return;
        if (seenPaused.has(e.networkId)) { provenance.onSourceGone(false); return; }
        seenPaused.add(e.networkId);
        const entries = e.request.postDataEntries ?? [], body = bodyOf(entries);
        if (!body.length) return; // No exact bytes: remains unattributed, never a guessed body.
        pausedPosts.set(e.networkId, { url: e.request.url, key: keyOf(e.request.url, body) });
        // An entry without bytes means the browser stated only part of the body: joined as before, never read as events.
        if (entries.every((entry) => Boolean(entry.bytes)) && !networkPosts.get(e.networkId)?.inlineKey
            && !isPosthogControl(new URL(e.request.url).pathname)) provenance.hold(postOf(e.networkId), body);
        pair(e.networkId);
    }) as never);
    cdp.on('Inspector.detached', (() => provenance.onDetached(closed())) as never);
    cdp.on('Inspector.targetCrashed', (() => provenance.onSourceGone(false)) as never);
    page.on('crash', () => provenance.onSourceGone(false));
    page.on('close', () => provenance.onSourceGone(true));
    try {
        await cdp.send('Inspector.enable');
        await cdp.send('Page.enable');
        await cdp.send('Page.setLifecycleEventsEnabled', { enabled: true });
        await cdp.send('Network.enable');
        await cdp.send('Fetch.enable', { patterns: [
            { urlPattern: '*://*.posthog.com/*', requestStage: 'Request' },
            { urlPattern: '*://posthog.com/*', requestStage: 'Request' },
        ] });
        const tree = await cdp.send('Page.getFrameTree') as { frameTree?: { frame?: { id?: string; loaderId?: string } } };
        const frame = tree.frameTree?.frame;
        if (frame?.id) provenance.setMainFrame(frame.id);
        if (frame?.loaderId && !provenance.lost) provenance.onCommitted(frame.loaderId);
        provenance.live = !provenance.lost && Boolean(frame?.loaderId);
    } catch {
        provenance.live = false;
    }
}

/** The page's provenance source. A page with no CDP source gets one whose every request stays unattributed. */
/** Call immediately before the journey closes `page` itself (J5.c's close-tab leg). No tracker: nothing to plan. */
export function planPageClose(page: unknown): void {
    documentTrackerIfAny(page)?.planClose();
}

export function documentTrackerOf(page: Page): DocumentProvenance {
    let provenance = sources.get(page);
    if (!provenance) { provenance = new DocumentProvenance(); sources.set(page, provenance); }
    return provenance;
}

/** The page's provenance source if the harness ever tracked the page (never creates one). */
export function documentTrackerIfAny(page: unknown): DocumentProvenance | undefined {
    return typeof page === 'object' && page !== null ? sources.get(page) : undefined;
}
