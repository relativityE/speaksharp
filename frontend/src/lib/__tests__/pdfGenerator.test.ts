import { generateSessionPdf, getSessionPdfFilename, getPdfFillerTableData } from '../pdfGenerator';
import autoTable from 'jspdf-autotable';
import { saveAs } from 'file-saver';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PracticeSession as Session } from '../../types/session';
import { deriveNextActionSignal } from '@/utils/nextAction';

vi.mock('jspdf', async (importOriginal) => {
  return await importOriginal<typeof import('jspdf')>();
});

// Mock toast
vi.mock('sonner', () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  },
}));

// Mock jspdf-autotable as a separate function (production uses autoTable(doc, ...) not doc.autoTable)
vi.mock('jspdf-autotable', () => ({
  default: vi.fn((doc: unknown) => {
    // Add lastAutoTable property to match internal autoTable behavior
    (doc as { lastAutoTable?: { finalY: number } }).lastAutoTable = { finalY: 100 };
  }),
}));

// Mock file-saver to avoid initMouseEvent error in test environment
vi.mock('file-saver', () => ({
  saveAs: vi.fn(),
}));

// Mock DOM methods
const mockCreateElement = vi.fn(() => ({
  href: '',
  download: '',
  click: vi.fn(),
}));
const mockAppendChild = vi.fn();
const mockRemoveChild = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  // Mock document methods
  vi.spyOn(document, 'createElement').mockImplementation(mockCreateElement as unknown as typeof document.createElement);
  vi.spyOn(document.body, 'appendChild').mockImplementation(mockAppendChild);
  vi.spyOn(document.body, 'removeChild').mockImplementation(mockRemoveChild);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(vi.fn());
});

afterEach(() => {
  vi.useRealTimers();
});

const getSavedPdf = async () => {
  const saveAsCalls = vi.mocked(saveAs).mock.calls;
  const savedPdf = saveAsCalls[saveAsCalls.length - 1];
  expect(savedPdf).toBeDefined();
  const [blob, filename] = savedPdf as [Blob, string];

  return {
    filename,
    text: await blob.text(),
  };
};

describe('generateSessionPdf', () => {
  // #1306 metrics-only: a saved session carries persisted measurements and a flat filler_counts map — NO
  // transcript, NO free-form AI prose, NO per-session custom words ever cross into the export.
  const mockSession: Session = {
    id: '123',
    user_id: 'user1',
    created_at: '2025-09-23T10:00:00Z',
    duration: 300,
    total_words: 120,
    wpm: 140,
    clarity_score: 88,
    filler_counts: { um: 5, like: 3 },
  } as unknown as Session;

  it('generates a metrics-only PDF (persisted measurements + filler table, never a transcript or custom-word rows)', async () => {
    await generateSessionPdf(mockSession, 'TestUser');
    const savedPdf = await getSavedPdf();

    // Verify first call: Session Metrics — every value is a persisted measurement, not a transcript recount.
    expect(autoTable).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      startY: 70,
      body: expect.arrayContaining([
        ['Metric', 'Value'],
        ['Total Words', '120'],
        ['Speaking Pace (WPM)', '140 (Optimal Range)'],
        // #1306 + #1231: the headline is the TRUE-filler tier — um(5). "like"(3) is a discourse marker, excluded
        // from the headline and from the per-word table (PO/Sam 2026-12-24).
        ['Total Filler Words', '5'],
        ['Transcription Mode', 'Not recorded'],
      ])
    }));

    // The retired per-session custom-word rows must never appear.
    const analyticsBody = vi.mocked(autoTable).mock.calls[0][1].body as string[][];
    expect(analyticsBody.flat()).not.toContain('Session ID');
    expect(analyticsBody.flat()).not.toContain('Engine Details');
    expect(analyticsBody.flat()).not.toContain('Tracked Custom Words');
    expect(analyticsBody.flat()).not.toContain('Custom Words Detected');

    // Verify second call: Filler words table (breakdown of the stored flat map).
    expect(autoTable).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({
      head: [['Filler Word', 'Frequency']],
      body: [['um', 5]]
    }));

    // Verify actual generated PDF text commands, not only DOM/export signals.
    expect(savedPdf.text).toContain('(SpeakSharp Session Report) Tj');
    // #1548: the measurement section is titled Session Metrics (evidence), never Analytics or Progress.
    expect(savedPdf.text).toContain('(Session Metrics) Tj');
    expect(savedPdf.text).not.toContain('(Vocal Analytics) Tj');
    expect(savedPdf.text).toContain('(Date: September 23rd, 2025) Tj');
    expect(savedPdf.text).toContain('(Duration: 5 minutes) Tj');
    // No transcript ever crosses into the export.
    expect(savedPdf.text).not.toContain('(Transcript) Tj');
    expect(savedPdf.filename).toBe('SpeakSharp_session_0_20250923.pdf');
  });

  it('exports the one saved action and no second action or clear-delivery comparison', async () => {
    const next_action_signal = deriveNextActionSignal({ durationSeconds: 120, wordCount: 300, wpm: 160, countedFillerTotal: 6 });
    await generateSessionPdf({ ...mockSession, next_action_signal } as Session, 'TestUser');
    const savedPdf = await getSavedPdf();
    // PO/Sam 2026-12-24: the older Progress page repeated an action and a clear-delivery movement the app no longer shows.
    expect(savedPdf.text).toContain('(Your Next Action) Tj');
    expect(savedPdf.text).toContain('Page 1 of 1');
    expect(savedPdf.text.match(/\(Your Next Action\) Tj/g)).toHaveLength(1);
    expect(savedPdf.text).toContain('(Session Metrics) Tj');
    for (const gone of ['Comparable Progress', 'Practice this next', 'Cut filler words toward', 'Clearer than your']) expect(savedPdf.text).not.toContain(gone);
  });

  // PO 2027-01-01: the report gives the same one step the review shows, never "you're on track" beside a pause step.
  it('exports the pause step of an on-pace Open Mic take, and keeps the on-track text when its silence was on target', async () => {
    const next_action_signal = deriveNextActionSignal({ durationSeconds: 120, wordCount: 280, wpm: 140, countedFillerTotal: 0 });
    const take = (silencePercentage: number, product = 'open_mic') => ({ ...mockSession, product, duration: 120, wpm: 140, next_action_signal,
      pause_metrics: { silencePercentage, transitionPauses: 6, extendedPauses: 2, longestPause: 3 } }) as Session;
    await generateSessionPdf(take(32), 'TestUser');
    expect((await getSavedPdf()).text).toContain('(Shorten your pauses.) Tj');
    vi.mocked(saveAs).mockClear();
    await generateSessionPdf(take(12), 'TestUser');
    const onTrack = (await getSavedPdf()).text;
    expect(onTrack).toContain('(Your Next Action) Tj');
    expect(onTrack).not.toContain('Shorten your pauses');
  });

  // #1258 (PM RETURN, #1535): callers report `session_pdf_downloaded` only on a real save, so the generator says which.
  it('resolves true once the PDF is handed to the browser, and false (with the failure toast) when generation fails', async () => {
    const { toast } = await import('sonner');
    await expect(generateSessionPdf(mockSession, 'TestUser')).resolves.toBe(true);
    expect(saveAs).toHaveBeenCalled();
    vi.mocked(saveAs).mockClear();
    vi.mocked(saveAs).mockImplementationOnce(() => { throw new Error('blocked by the browser'); });
    await expect(generateSessionPdf(mockSession, 'TestUser')).resolves.toBe(false);
    // The person still sees the failure (the generator's toast wrapper forwards to sonner's error toast).
    expect(vi.mocked(toast.error).mock.calls.some((c) => String(c[0]).includes('Failed to generate PDF report'))).toBe(true);
  });

  it('names same-day sessions without account identifiers, using session number and date', () => {
    const firstSession = {
      ...mockSession,
      id: 'session-a',
      created_at: '2025-09-23T09:00:00Z',
    };
    const secondSession = {
      ...mockSession,
      id: 'session-b',
      created_at: '2025-09-23T10:00:00Z',
    };
    const nextDaySession = {
      ...mockSession,
      id: 'session-c',
      created_at: '2025-09-24T10:00:00Z',
    };

    expect(getSessionPdfFilename(firstSession, 'speaker@example.com', [firstSession, secondSession, nextDaySession]))
      .toBe('SpeakSharp_session_0_20250923.pdf');
    expect(getSessionPdfFilename(secondSession, 'speaker@example.com', [firstSession, secondSession, nextDaySession]))
      .toBe('SpeakSharp_session_1_20250923.pdf');
    expect(getSessionPdfFilename(nextDaySession, 'speaker@example.com', [firstSession, secondSession, nextDaySession]))
      .toBe('SpeakSharp_session_0_20250924.pdf');
  });

  it('exports saved Focus results and the same missed-point action, not generic maintenance praise', async () => {
    const next_action_signal = deriveNextActionSignal({ durationSeconds: 120, wordCount: 280, wpm: 140, countedFillerTotal: 0 });
    const session = { ...mockSession, product: 'focus_points', next_action_signal } as Session;
    await generateSessionPdf(session, 'TestUser', false, [], undefined, {
      kind: 'coverage', total: 3, detected: 2, brief: null, points: [
        { label: 'Explain the problem', status: 'detected', meaningVerified: true, detectedAtSeconds: 20 },
        { label: 'Name the owner', status: 'detected', meaningVerified: true, partial: true, detectedAtSeconds: 30 },
        { label: 'Set the deadline', status: 'not_detected', meaningVerified: true, detectedAtSeconds: null },
      ],
    });
    const { text } = await getSavedPdf();
    expect(text).toContain('Focus Points results');
    expect(text).toContain('Detected: Explain the problem');
    expect(text).toContain('Partly detected: Name the owner');
    expect(text).toContain('Not detected: Set the deadline');
    expect(text).toContain('Set the deadline: Say it before you close.');
    expect(text).not.toContain('Keep it up');
  });

  it('does not claim a Focus result or generic action with missing meaning evidence', async () => {
    const next_action_signal = deriveNextActionSignal({ durationSeconds: 120, wordCount: 280, wpm: 140, countedFillerTotal: 0 });
    await generateSessionPdf({ ...mockSession, product: 'focus_points', next_action_signal } as Session, 'TestUser', false, [], undefined, {
      kind: 'coverage', total: 1, detected: 1, brief: null,
      points: [{ label: 'Name the owner', status: 'detected', meaningVerified: false, detectedAtSeconds: 20 }],
    });
    const { text } = await getSavedPdf();
    expect(text).toContain('Meaning unverified: Name the owner');
    expect(text).toContain('No verified Focus Points action is available for this take.');
    expect(text).not.toContain('Keep it up');
  });

  it('formats short session durations in seconds instead of rounding to 0 minutes', async () => {
    await generateSessionPdf({
      ...mockSession,
      duration: 14,
    });
    const savedPdf = await getSavedPdf();

    expect(savedPdf.text).toContain('(Duration: 14 seconds) Tj');
  });

  it('excludes synthetic total filler rows and keeps a real zero beside measured pauses', async () => {
    await generateSessionPdf({
      ...mockSession,
      engine: 'private',
      model_name: 'whisper-tiny.en',
      engine_version: 'transformers-js-2.17',
      device_type: 'cpu',
      filler_counts: {
        um: 2,
        like: 3,
      },
      pause_metrics: {
        silencePercentage: 4,
        transitionPauses: 3,
        extendedPauses: 0,
        longestPause: 1.2,
      },
    } as unknown as Session);

    expect(autoTable).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      body: expect.arrayContaining([
        ['Transcription Mode', 'Private'],
        ['Silence Percentage', '4.0%'],
        ['Short Pauses (0.5-1.5s)', '3'],
        ['Long Pauses (>1.5s)', '0'],
        ['Longest Pause', '1.2s'],
      ])
    }));

    expect(autoTable).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({
      body: [['um', 2]]
    }));
  });

  it('#1818: the filler table says the "uh" and "ah" counts are estimates only when it lists one of them', async () => {
    const foot = () => (vi.mocked(autoTable).mock.calls[1][1] as { foot?: Array<Array<{ content: string }>> }).foot;
    await generateSessionPdf({ ...mockSession, filler_counts: { um: 1, uh: 3 } } as unknown as Session);
    expect(foot()?.[0][0].content).toBe('"Uh" and "ah" counts are estimates. One can be counted as the other.');
    vi.mocked(autoTable).mockClear();
    await generateSessionPdf({ ...mockSession, filler_counts: { um: 1, you_know: 3 } } as unknown as Session);
    expect(foot()).toBeUndefined();
  });

  // PO/Sam 2026-12-24: the PDF follows the saved evidence. An all-zero snapshot is what the app saves when no audio
  // reached the pause detector, so it is unknown, like a missing one.
  it.each([
    ['missing', undefined],
    ['partial', { silencePercentage: 4 }],
    ['all zero', { silencePercentage: 0, transitionPauses: 0, extendedPauses: 0, longestPause: 0 }],
  ])('CASUALTY: %s pause evidence reads Not measured, never 0', async (_name, pause_metrics) => {
    await generateSessionPdf({ ...mockSession, pause_metrics } as unknown as Session);
    const body = vi.mocked(autoTable).mock.calls[0][1].body as string[][];
    for (const row of ['Silence Percentage', 'Short Pauses (0.5-1.5s)', 'Long Pauses (>1.5s)', 'Longest Pause']) {
      expect(body).toContainEqual([row, 'Not measured']);
    }
  });

  it.each([0, undefined, NaN])('CASUALTY: an unknown length (%s) reads Not measured, never "0 seconds"', async (duration) => {
    await generateSessionPdf({ ...mockSession, duration } as unknown as Session);
    expect((await getSavedPdf()).text).toContain('(Duration: Not measured) Tj');
  });

  it('CASUALTY: the legacy Clear Delivery diagnostic is not in the PDF', async () => {
    await generateSessionPdf({ ...mockSession, clarity_score: 90 } as unknown as Session);
    const body = vi.mocked(autoTable).mock.calls[0][1].body as string[][];
    expect(body.flat().join(' ')).not.toMatch(/clear.delivery|clarity/i);
  });

  it('handles sessions with no measured filler map (NULL → no filler table)', async () => {
    const noFillers = { ...mockSession, filler_counts: null };
    await generateSessionPdf(noFillers as unknown as Session);

    // autoTable is called ONCE for analytics — an unmeasured filler map produces no filler table.
    expect(autoTable).toHaveBeenCalledTimes(1);
    expect(autoTable).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      body: expect.arrayContaining([['Metric', 'Value']])
    }));
  });

  it('CASUALTY #1472: an empty filler map ({}) renders NO filler table and NO zero headline (Not measured, never a clean 0)', async () => {
    await generateSessionPdf({
      ...mockSession,
      filler_counts: {}, // an unverifiable zero over saved words — never "no fillers"
    } as unknown as Session);

    expect(autoTable).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      body: expect.arrayContaining([['Total Filler Words', 'Not measured']]),
    }));
    const fillerTableRendered = vi.mocked(autoTable).mock.calls.some(
      ([, opts]) => JSON.stringify((opts as { head?: unknown })?.head ?? null).includes('Filler Word'),
    );
    expect(fillerTableRendered).toBe(false);
  });

  it('#1306: NEVER renders a transcript page or free-form AI coaching page (metrics-only)', async () => {
    await generateSessionPdf({
      ...mockSession,
      next_action_signal: {
        reasonCode: 'HIGH_FILLER_RATE', actionCode: 'REDUCE_FILLERS', metric: 'filler_rate',
        value: 0.08, comparator: 'above_baseline', templateVersion: 'rec_v1',
      },
    } as unknown as Session);
    const savedPdf = await getSavedPdf();

    // No transcript page, no AI coaching page — content never crosses into the export.
    expect(savedPdf.text).not.toContain('(Transcript) Tj');
    expect(savedPdf.text).not.toContain('(AI Coaching Suggestions) Tj');
    // The structured next action IS rendered (copy comes from code, not the database).
    expect(savedPdf.text).toContain('(Your Next Action) Tj');
    expect(savedPdf.text).toContain('(Trim the filler words) Tj');
  });

  it('#1306: omits the next-action page when a non-completed session has no next_action_signal', async () => {
    await generateSessionPdf({ ...mockSession } as unknown as Session);
    const savedPdf = await getSavedPdf();
    expect(savedPdf.text).not.toContain('(Your Next Action) Tj');
    expect(savedPdf.text).not.toContain('(Transcript) Tj');
  });

  it('#1306: a COMPLETED session missing its next action prints a data-integrity failure, never hides it', async () => {
    await generateSessionPdf({
      ...mockSession,
      status: 'completed',
      next_action_signal: undefined,
    } as unknown as Session);
    const savedPdf = await getSavedPdf();
    expect(savedPdf.text).toContain('(Your Next Action) Tj');
    expect(savedPdf.text).toContain('(Data integrity error: this completed session is missing its next action.) Tj');
  });

  it.each([
    ['Free', false],
    ['Pro', true],
  ])('adds the SpeakSharp watermark to every generated page for %s exports', async (_tier, isPro) => {
    // Long saved speech spans multiple pages; each one must carry unobtrusive footer branding.
    await generateSessionPdf({
      ...mockSession,
      transcript_state: 'available',
      transcript: 'Speech practice content. '.repeat(900),
      next_action_signal: {
        reasonCode: 'ON_TRACK', actionCode: 'MAINTAIN', metric: 'none',
        value: 0, comparator: 'within_target', templateVersion: 'rec_v1',
      },
    } as unknown as Session, 'TestUser', isPro);
    const savedPdf = await getSavedPdf();

    const visibleWatermarkCommands = savedPdf.text.match(/\(SpeakSharp\) Tj/g) ?? [];
    const pageFooters = savedPdf.text.match(/Page \d+ of \d+/g) ?? [];
    expect(pageFooters.length).toBeGreaterThan(1);
    expect(visibleWatermarkCommands).toHaveLength(pageFooters.length);
    expect(savedPdf.text).not.toContain('(Generated by SpeakSharp) Tj');
    expect(document.body).toHaveAttribute('data-pdf-token', 'watermarked');
  });
});

describe('getPdfFillerTableData — the stored flat filler_counts is authoritative (no transcript to recount)', () => {
  const base = {
    id: 's', user_id: 'u', created_at: '', updated_at: '', title: 't', duration: 60,
  } as unknown as Session;

  it('a measured ZERO ({}) renders NO filler rows', () => {
    const rows = getPdfFillerTableData({
      ...base,
      filler_counts: {}, // measured zero
    } as unknown as Session);
    expect(rows).toEqual([]);
  });

  it('CASUALTY: lists only um, uh, ah and "you know"; "like" and other everyday words are not fillers', () => {
    const rows = getPdfFillerTableData({
      ...base,
      filler_counts: { like: 9, so: 4, you_know: 2, ah: 1, uh: 0, um: 3 },
    } as unknown as Session);
    expect(rows).toEqual([['um', 3], ['ah', 1], ['you know', 2]]);
  });

  it('persisted fillers render from the saved flat map', () => {
    const rows = getPdfFillerTableData({
      ...base,
      filler_counts: { um: 3 },
    } as unknown as Session);
    expect(rows).toEqual([['um', 3]]);
  });

  it('an UNMEASURED map (null) renders NO rows (there is no transcript fallback to recount)', () => {
    const rows = getPdfFillerTableData({
      ...base,
      filler_counts: null,
    } as unknown as Session);
    expect(rows).toEqual([]);
  });

  it('an INVALID / prose-bearing map fails closed to NO rows (never smuggles a key through)', () => {
    const rows = getPdfFillerTableData({
      ...base,
      filler_counts: { 'a confidential phrase': 1 } as unknown as Record<string, number>,
    } as unknown as Session);
    expect(rows).toEqual([]);
  });
});

describe('generateSessionPdf — metric-presence: unmeasured metrics read Not measured, never a sentinel zero', () => {
  const base = (over: Partial<Session>): Session => ({
    id: 'mp', user_id: 'user1', created_at: '2025-09-23T10:00:00Z', duration: 300,
    ...over,
  } as unknown as Session);

  it('says Not measured (not a measured zero) for absent words and an unmeasured filler map', async () => {
    await generateSessionPdf(base({ total_words: undefined, filler_counts: undefined }), 'TestUser');
    expect(autoTable).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      body: expect.arrayContaining([
        ['Total Words', 'Not measured'],
        ['Total Filler Words', 'Not measured'],
      ]),
    }));
  });

  it('renders persisted measurements when they exist', async () => {
    await generateSessionPdf(base({ total_words: 120, filler_counts: { um: 2 } }), 'TestUser');
    expect(autoTable).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      body: expect.arrayContaining([
        ['Total Words', '120'],
        ['Total Filler Words', '2'],
      ]),
    }));
  });

  it('CASUALTY #1472 (Browser PM 6102458581): a discourse-only map ({ like: 2 }) over saved words has NO "0" filler total', async () => {
    await generateSessionPdf(base({ total_words: 190, filler_counts: { like: 2 } }), 'TestUser');
    expect(autoTable).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      body: expect.arrayContaining([['Total Filler Words', 'Not measured']]),
    }));
  });

  it('CASUALTY #1472: an empty filler map ({}) with an absent word count says Not measured for both, never a zero', async () => {
    await generateSessionPdf(base({ total_words: undefined, filler_counts: {} }), 'TestUser');
    expect(autoTable).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({
      body: expect.arrayContaining([
        ['Total Words', 'Not measured'],
        ['Total Filler Words', 'Not measured'],
      ]),
    }));
    // No legacy universal-score / coaching rows for any session.
    const body = vi.mocked(autoTable).mock.calls[0][1].body as string[][];
    expect(body.flat()).not.toContain('SpeakSharp Score');
    expect(body.flat()).not.toContain('Coaching Suggestion');
  });

  // ---------------------------------------------------------------------------------------------
  // #1306 Step 3 subtask C — the PDF must export a transcript ONLY for an opened `available` session.
  //
  // It consumes the same resolved view the review surface uses, so screen and export cannot disagree
  // about the same session. It never refetches and never reconstructs text: exporting an expired
  // transcript would put content in a downloadable file after its retention window closed.
  // ---------------------------------------------------------------------------------------------
  describe('transcript export is gated on the server transcript_state', () => {
    const TRANSCRIPT_MARKER = 'PDFTRANSCRIPTCANARYa83f21';
    // Local fixture — this describe sits under a different parent than the outer mockSession, so it
    // owns its own data rather than depending on an enclosing scope it cannot see.
    const baseForTranscript = {
      id: 'pdf-transcript-1',
      user_id: 'user1',
      created_at: '2025-09-23T10:00:00Z',
      duration: 300,
      total_words: 120,
      wpm: 140,
      clarity_score: 88,
      filler_counts: { um: 5 },
    };
    const sessionWith = (state: string | null, transcript: string | null) => ({
      ...baseForTranscript,
      transcript_state: state,
      transcript,
    } as unknown as Session);

    it('INCLUDES the transcript when the server says available', async () => {
      await generateSessionPdf(sessionWith('available', `spoken ${TRANSCRIPT_MARKER} words`), 'TestUser');
      const { text } = await getSavedPdf();
      // Positive control for every absence assertion below: the marker IS exportable when permitted.
      expect(text).toContain(TRANSCRIPT_MARKER);
    });

    it.each([
      ['expired', 'expired'],
      ['not_captured', 'not_captured'],
    ])('EXCLUDES the transcript when the server says %s — even though the text is present', async (_l, state) => {
      // The row still carries text (a stale/malformed response). Exporting it would leak content past
      // retention into a file that outlives the session.
      await generateSessionPdf(sessionWith(state, `spoken ${TRANSCRIPT_MARKER} words`), 'TestUser');
      const { text } = await getSavedPdf();
      expect(text).not.toContain(TRANSCRIPT_MARKER);
    });

    it('does not fabricate a transcript page when available carries no usable text', async () => {
      await generateSessionPdf(sessionWith('available', '   '), 'TestUser');
      const { text } = await getSavedPdf();
      expect(text).not.toContain(TRANSCRIPT_MARKER);
    });

    /** The footer writes `Page i of N` on every page, so N is recoverable from the artifact. */
    const pageCountOf = (text: string): number => {
      const matches = [...text.matchAll(/Page \d+ of (\d+)/g)].map(m => Number(m[1]));
      return matches.length ? Math.max(...matches) : 0;
    };

    it('PAGINATES a long transcript — page COUNT grows, not just the text stream', async () => {
      // The decisive property. `doc.text(linesArray)` still writes every line into the content stream —
      // it simply runs them off the bottom of one page — so asserting "the tail is in the artifact"
      // passes with or without pagination and proves nothing. Page count is what actually changes.
      const filler = Array.from({ length: 2000 }, (_, i) => `line ${i} of practice speech content`).join(' ');
      const TAIL = 'PDFPAGECOUNTTAILk3';

      await generateSessionPdf(sessionWith('available', 'short transcript'), 'TestUser');
      const shortPages = pageCountOf((await getSavedPdf()).text);

      await generateSessionPdf(sessionWith('available', `${filler} ${TAIL}`), 'TestUser');
      const longText = (await getSavedPdf()).text;
      const longPages = pageCountOf(longText);

      // Control: the footer was found at all, so a zero count is not silently compared.
      expect(shortPages, 'no page footer found — the count proves nothing').toBeGreaterThan(0);
      // A ~40k-character transcript cannot fit on the short version's page budget.
      expect(longPages).toBeGreaterThan(shortPages);
      expect(longText).toContain(TAIL);
    });

    it('the long-transcript tail survives alongside the footer', async () => {
      // The v2 contract permits up to 50,000 characters. Handing every split line to ONE doc.text call
      // writes them all onto a single page: the overflow is silently dropped and the footer overprints
      // the body. A unique TAIL marker proves the end of a long transcript actually survives export.
      const HEAD = 'PDFHEADMARKER0001';
      const TAIL = 'PDFTAILMARKERzzzz9';
      const filler = Array.from({ length: 2000 }, (_, i) => `line ${i} of practice speech content`).join(' ');
      const long = `${HEAD} ${filler} ${TAIL}`;
      expect(long.length).toBeGreaterThan(40000); // near the 50k contract boundary

      await generateSessionPdf(sessionWith('available', long), 'TestUser');
      const { text } = await getSavedPdf();
      expect(text).toContain(HEAD);
      expect(text).toContain(TAIL);
      expect(pageCountOf(text)).toBeGreaterThan(1);
    });

    it('a paginated transcript does not collide with the page footer', async () => {
      const TAIL = 'PDFFOOTERSAFETAILq7';
      const filler = Array.from({ length: 2000 }, (_, i) => `line ${i} of practice speech content`).join(' ');
      await generateSessionPdf(sessionWith('available', `${filler} ${TAIL}`), 'TestUser');
      const { text } = await getSavedPdf();
      // Both the transcript tail and the footer must survive — neither overwrites the other.
      expect(text).toContain(TAIL);
      expect(text).toMatch(/Page \d+ of \d+/);
    });

    it('fails closed on an unknown state rather than exporting on a guess', async () => {
      await generateSessionPdf(sessionWith('something_new', `spoken ${TRANSCRIPT_MARKER} words`), 'TestUser');
      const { text } = await getSavedPdf();
      expect(text).not.toContain(TRANSCRIPT_MARKER);
    });
  });
});

describe('#1573 Codex P1 (review 5460913397) — the save is bound to the initiating login', () => {
  const boundSession = { id: '123', user_id: 'owner-a', created_at: '2026-10-08T12:00:00Z', duration: 60, total_words: 10, wpm: 100, clarity_score: 80, transcript: 'x' } as unknown as Session;
  it('CASUALTY: a login that already changed means nothing is saved and false is returned', async () => {
    vi.mocked(saveAs).mockClear();
    await expect(generateSessionPdf(boundSession, 'Ann', false, [], () => false)).resolves.toBe(false);
    expect(saveAs).not.toHaveBeenCalled();
  });

  it('CONTROL: an unchanged login saves as before', async () => {
    vi.mocked(saveAs).mockClear();
    await expect(generateSessionPdf(boundSession, 'Ann', false, [], () => true)).resolves.toBe(true);
    expect(saveAs).toHaveBeenCalledTimes(1);
  });
});

describe('#1573 Codex P1 4223029906 — no prior-account filename once the login changed', () => {
  const boundSession2 = { id: '124', user_id: 'owner-a', created_at: '2026-10-08T12:00:00Z', duration: 60, total_words: 10, wpm: 100, clarity_score: 80 } as unknown as Session;
  it('CASUALTY: the "Saving as" toast (which names the previous account) is never shown, and both toasts are dismissed', async () => {
    const { toast } = await import('sonner');
    vi.mocked(toast.info).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    vi.mocked(saveAs).mockClear();
    await expect(generateSessionPdf(boundSession2, 'previous@account.example', false, [], () => false)).resolves.toBe(false);
    expect(saveAs).not.toHaveBeenCalled();
    expect(vi.mocked(toast.info).mock.calls.some(([msg]) => /Saving as/.test(String(msg)))).toBe(false);
    expect(vi.mocked(toast.dismiss).mock.calls.map(([id]) => id).sort()).toEqual(['pdf-gen', 'pdf-gen-name']);
  });
});
