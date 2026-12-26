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

/**
 * A PostHog request that cannot carry an event: the SDK's own files (GET /array/…, /static/…) or a flags POST, over HTTPS to posthog.com
 * or a subdomain. Any other request might, a GET included (older SDKs put events in the URL), so it is never one of these.
 */
export const isPosthogEventless = (url: string, method: string): boolean => {
    try {
        const { protocol, host, pathname } = new URL(url);
        return protocol === 'https:' && /^(?:[a-z0-9-]+\.)*posthog\.com$/.test(host)
            && ((method === 'GET' && /^\/(array|static)\/./.test(pathname)) || (method === 'POST' && /^\/flags\/?$/.test(pathname)));
    } catch { return false; }
};

/**
 * The browser's own id for each request Playwright reports: the same `requestId` the page's CDP session sees, and the only
 * exact join between the two. Playwright (1.57) has no public accessor for it, and forgets it once the request ends, which can
 * be before the test hears of the request (a beacon sent while leaving the page). So it is noted as Playwright starts each one.
 * Reads only, until `stop`. Anything unexpected (another engine, a changed internal, two ids for one request) yields null, and that
 * request then stays unknown.
 */
function browserRequestIds(page: unknown): { idOf: (request: unknown) => string | null; stop: () => void } {
    const ids = new WeakMap<object, string>();
    try {
        const toImpl = (page as { _connection: { toImpl: (x: unknown) => unknown } })._connection.toImpl;
        const server = toImpl(page) as {
            browserContext: Record<'on' | 'off', (event: 'request', listener: (request: object) => void) => void>;
            delegate: { _networkManager: { _requestIdToRequest: Map<string, { request: unknown }> } };
        };
        const note = (started: object) => {
            try {
                const found = [...server.delegate._networkManager._requestIdToRequest].filter(([, known]) => known.request === started);
                if (found.length === 1 && typeof found[0]![0] === 'string') ids.set(started, found[0]![0]);
            } catch { /* not noted: stays unknown */ }
        };
        server.browserContext.on('request', note);
        return {
            idOf: (request) => { try { return ids.get(toImpl(request) as object) ?? null; } catch { return null; } },
            stop: () => { try { server.browserContext.off('request', note); } catch { /* the context is gone */ } },
        };
    } catch { return { idOf: () => null, stop: () => undefined }; }
}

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

/** Report-only: why a page's document provenance is not proven (`DocumentProvenance.unprovenCause`). */
export type UnprovenCause = 'never-live' | 'source-lost' | 'detach-awaiting-close' | 'continuation-unacknowledged'
    | 'continuation-refused' | 'continuation-settled-after-close' | 'closed-with-continuation-pending';

/**
 * One paused request released to the browser. The object itself is the binding: `own` is set only when THIS paused request, an
 * eligible PostHog POST with every byte of its body stated, agreed with the browser's Network record for it. No id or content is looked up later.
 */
export interface PausedRelease {
    own?: { key: string; record: BrowserRecord };
    /** It cannot carry an event (`isPosthogEventless`), so there is nothing in it to attribute. */
    eventless?: boolean;
    /** Another paused request stated the same Fetch or Network id, so neither id says which request this was. */
    reused?: boolean;
    /** What became of a release still unacknowledged at a planned close: acknowledged late, or ended by the close itself. */
    outcome?: 'acknowledged' | 'target-closed';
}

/** What Playwright's CDP session says when its page has closed (the only refusal seen in a local Chromium). Any other refusal is a refusal. */
const TARGET_CLOSED = 'cdpSession.send: Target page, context or browser has been closed';
const isTargetClosed = (error: unknown): boolean => error instanceof Error && error.message.split('\n')[0] === TARGET_CLOSED;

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
    /** Paused requests released to the browser and not yet acknowledged. */
    private readonly pending = new Set<PausedRelease>();
    /**
     * Nightly 51804393186 (J5.c), reproduced in a local Chromium: a page posts analytics as it closes, and the target ends
     * before the browser acknowledges the release. The missing acknowledgement says nothing about WHO sent WHAT, so at a close
     * the journey PLANNED such a request is judged on its own evidence (`accounted`), at the end. At any other close it is lost.
     */
    private readonly unacknowledged = new Set<PausedRelease>();

    /**
     * Exactly this request: the close (or a late acknowledgement) is known to be what ended its release, its own Network record
     * is the only record of its bytes, and the tap's only read of them joined to it. Anything missing, repeated or reused: unknown.
     */
    private accounted({ own, reused, outcome, eventless }: PausedRelease): boolean {
        if (reused || !outcome) return false;
        // Nightly 51944661397 (J5.c, J6), reproduced in a local Chromium: the SDK was still loading one of its own files when the journey
        // closed the tab. Only an event POST could be accounted for below, so that load held the page although it says nothing.
        if (eventless) return true;
        if (!own) return false;
        const refs = this.refs.get(own.key) ?? [], records = this.records.get(own.key) ?? [];
        return refs.length === 1 && refs[0].resolved && records.length === 1 && records[0] === own.record;
    }

    /** Whether everything this page sent can be attributed: a live source that was never lost. */
    get proven(): boolean {
        return this.live && !this.lost && !this.detachPending && this.pending.size === 0
            && [...this.unacknowledged].every((release) => this.accounted(release));
    }

    /** The first way this source was lost, for report-only evidence. Never read by a verdict. */
    private lostCause: UnprovenCause | null = null;
    private loseAs(cause: UnprovenCause): void {
        this.lostCause ??= cause;
    }
    /**
     * Report-only (J5.c/J6 12-21 HOLD, `unprovenPages` 1): why `proven` is false, so a hosted receipt can tell a source
     * that was never live from one lost at a planned close with a paused analytics request still unacknowledged. Null
     * when proven. Never changes `proven` or any verdict.
     */
    get unprovenCause(): UnprovenCause | null {
        if (this.proven) return null;
        if (!this.live) return 'never-live';
        if (this.lost) return this.lostCause ?? 'source-lost';
        if (this.detachPending) return 'detach-awaiting-close';
        if (this.pending.size === 0) return 'closed-with-continuation-pending';
        return 'continuation-unacknowledged';
    }

    /** Terminal acceptance cannot outrun a continuation the browser has not acknowledged. */
    beginContinuation(release: PausedRelease): void { this.pending.add(release); }
    settleContinuation(release: PausedRelease, ok: boolean, targetClosed = false): void {
        this.pending.delete(release);
        if (this.unacknowledged.has(release) && (ok || targetClosed)) { release.outcome = ok ? 'acknowledged' : 'target-closed'; return; }
        if (!ok) this.loseAs('continuation-refused');
        else if (this.ended) this.loseAs('continuation-settled-after-close');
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

    /** Hidden bodies by the browser's request id, until they are read. `recorded`: the browser's Network record agreed. Memory-only. */
    private readonly held = new Map<string, { body: Buffer; recorded: boolean }>();
    /** Who waits for a hidden body, by the browser's request id. Null once settled, so one id is never read for two requests. */
    private readonly readers = new Map<string, { request: object; read: ((body: Buffer) => void)[] } | null>();
    browserIds: ReturnType<typeof browserRequestIds> = { idOf: () => null, stop: () => undefined };
    private get sourceGone(): boolean { return this.lost || this.ended || this.detachPending; }

    /**
     * Nightly 50440189383: Playwright exposes no body for a Blob POST, while this session already holds its exact bytes.
     * `read` gets them only for the browser's own id of THIS request (`browserRequestIds`); no URL, order or time is matched,
     * so a request whose counterpart never arrives stays unknown. It runs after the current event, once every listener is in.
     */
    onHidden(request: object, read: (body: Buffer) => void): void {
        const id = this.browserIds.idOf(request);
        if (id === null) return;
        const waiting = this.readers.get(id);
        if (waiting === undefined) this.readers.set(id, { request, read: [read] });
        else if (waiting?.request === request) waiting.read.push(read);
        else { this.readers.set(id, null); this.drop(id); }
        this.settleHidden(id);
    }

    /** Keeps a complete body until it is read, within the per-body and per-page bounds. */
    hold(id: string, body: Buffer): void {
        let waiting = 0;
        for (const other of this.held.values()) waiting += other.body.length;
        if (this.sourceGone || body.length > STATED_BODY_MAX_BYTES || waiting + body.length > STATED_PAGE_MAX_BYTES) return;
        this.held.set(id, { body, recorded: false });
    }
    drop(id: string): void { this.held.delete(id); }

    /** The browser's Network record and its paused request agree on this id. */
    onHiddenRecorded(id: string): void {
        const held = this.held.get(id);
        if (held) held.recorded = true;
        this.settleHidden(id);
    }

    /** The source ended or was lost: nothing held is read any more, so nothing is kept and no request is watched. */
    private releaseHidden(): void { this.held.clear(); this.readers.clear(); this.browserIds.stop(); }

    private settleHidden(id: string): void {
        queueMicrotask(() => {
            const held = this.held.get(id), waiting = this.readers.get(id);
            if (this.sourceGone || !held?.recorded || !waiting) return;
            this.drop(id);
            this.readers.set(id, null);
            for (const read of waiting.read) read(held.body);
        });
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
        if (pageClosed) {
            this.ended = true; this.detachPending = false;
            if (this.closePlanned) { for (const release of this.pending) this.unacknowledged.add(release); this.pending.clear(); }
            else if (this.pending.size > 0) { this.loseAs('closed-with-continuation-pending'); this.lost = true; }
        } else { this.loseAs('source-lost'); this.lost = true; }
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
    provenance.browserIds = browserRequestIds(page);
    const closed = () => { try { return page.isClosed(); } catch { return false; } };
    cdp.on('Page.frameNavigated', ((e: CdpFrameNavigated) => { if (!e.frame.parentId) provenance.onCommitted(e.frame.loaderId, e.frame.id); }) as never);
    cdp.on('Page.lifecycleEvent', ((e: CdpLifecycleEvent) => { if (e.name === 'init') provenance.onInit(e.loaderId, e.frameId, e.timestamp); }) as never);
    // Chromium 143's Network.getRequestPostData corrupts binary Blob payloads.
    // Fetch exposes exact postDataEntries bytes and a browser-native networkId.
    // Freeze the loader/clock on Network's event, never when a paused body arrives.
    const networkPosts = new Map<string, { url: string; record: BrowserRecord; inlineKey?: string }>();
    const pausedPosts = new Map<string, { url: string; key: string; release: PausedRelease; complete: boolean }>();
    const seenNetwork = new Set<string>(), seenPaused = new Set<string>();
    const released = new Map<string, PausedRelease>();
    const pair = (id: string) => {
        const network = networkPosts.get(id), paused = pausedPosts.get(id);
        if (!network || !paused) return;
        networkPosts.delete(id); pausedPosts.delete(id);
        if (network.url !== paused.url) { provenance.onSourceGone(false); return; }
        if (paused.complete && (!network.inlineKey || network.inlineKey === paused.key)) paused.release.own = { key: paused.key, record: network.record };
        if (network.inlineKey) {
            provenance.drop(id); // Playwright exposes this body itself.
            if (network.inlineKey !== paused.key) provenance.onSourceGone(false);
        } else {
            provenance.onKeyedRecord(paused.key, network.record);
            provenance.onHiddenRecorded(id);
        }
    };
    cdp.on('Network.requestWillBeSent', ((e: CdpRequestWillBeSent) => {
        provenance.onClock(e.timestamp, e.wallTime);
        if (!isPosthogPost(e.request.url, e.request.method)) return;
        const record = provenance.classify(e.loaderId), inline = bodyOf(e.request.postDataEntries);
        if (inline.length) provenance.onRecord(e.request.url, inline, record);
        if (seenNetwork.has(e.requestId)) { if (!inline.length) provenance.onSourceGone(false); return; }
        seenNetwork.add(e.requestId);
        networkPosts.set(e.requestId, { url: e.request.url, record, ...(inline.length ? { inlineKey: keyOf(e.request.url, inline) } : {}) });
        pair(e.requestId);
    }) as never);
    cdp.on('Fetch.requestPaused', ((e: CdpPausedRequest) => {
        const release: PausedRelease = { eventless: isPosthogEventless(e.request.url, e.request.method) };
        provenance.beginContinuation(release);
        // The request continues FIRST: nothing below (copying, hashing, decoding) may hold up what the page sent.
        // Do not fulfill, rewrite headers/body or retry. Cooperates with Playwright's own route handler.
        try {
            void cdp.send('Fetch.continueRequest', { requestId: e.requestId }).then(
                () => provenance.settleContinuation(release, true), (error) => provenance.settleContinuation(release, false, isTargetClosed(error)),
            );
        } catch { provenance.settleContinuation(release, false); }
        for (const id of [`fetch ${e.requestId}`, ...(e.networkId ? [`network ${e.networkId}`] : [])]) {
            const earlier = released.get(id);
            if (earlier) { earlier.reused = true; release.reused = true; } else released.set(id, release);
        }
        if (!isPosthogPost(e.request.url, e.request.method) || !e.networkId) return;
        if (seenPaused.has(e.networkId)) { provenance.onSourceGone(false); return; }
        seenPaused.add(e.networkId);
        const entries = e.request.postDataEntries ?? [], body = bodyOf(entries);
        if (!body.length) return; // No exact bytes: remains unattributed, never a guessed body.
        // An entry without bytes means the browser stated only part of the body: joined as before, never read as events, and never
        // enough to account for a release left unacknowledged at a planned close.
        const complete = entries.every((entry) => Boolean(entry.bytes));
        pausedPosts.set(e.networkId, { url: e.request.url, key: keyOf(e.request.url, body), release, complete });
        if (complete && !networkPosts.get(e.networkId)?.inlineKey
            && !isPosthogControl(new URL(e.request.url).pathname)) provenance.hold(e.networkId, body);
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
