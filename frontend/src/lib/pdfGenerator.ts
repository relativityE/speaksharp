import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { saveAs } from 'file-saver';
import { PracticeSession as Session } from '../types/session';
import { format, parseISO } from 'date-fns';
import { validateNextActionSignal, renderNextActionCopy } from '@/contracts/nextActionSignal';
import { openMicNextAction, savedNextActionCopy } from '@/services/review/savedNextAction';
import logger from './logger';
import { formatSessionRecordingMode } from '@/utils/engineLabels';
import { getSessionAnalysisMetrics } from '@/utils/sessionAnalysis';
import { COUNTED_FILLER_KEYS, UH_AH_ESTIMATE_NOTE, namesUhOrAh, readPersistedFillerCounts } from '@/contracts/fillerCounts';
import { ZERO_FILLERS_COPY } from '@/contracts/fillerEvidence';
import { hasValidPauseEvidence } from '@/contracts/pauseEvidence';
import { summarizeSavedMeaning, type SavedFocusPointsCoverage } from '@/services/objective/savedFocusPointsCoverage';
import { pointsMadeCopy } from '@/services/review/savedNextAction';
import { savedFocusReview, noFocusActionReason } from '@/services/review/focusMeaningReview';

// A more specific type for the internal, undocumented API
interface jsPDFInternal {
  getNumberOfPages: () => number;
  pageSize: {
    height: number;
    width: number;
  };
}

import { toast } from '@/lib/toast';
import { resolveTranscriptView } from './storage';

const PDF_WATERMARK_TEXT = 'SpeakSharp';

/** PO/Sam 2026-12-24: the one word for a value this take has no evidence for. Never a zero. */
const NOT_MEASURED = 'Not measured';

const formatOptionalNumber = (value: number | null | undefined, formatter: (value: number) => string) =>
  typeof value === 'number' ? formatter(value) : NOT_MEASURED;

const formatDuration = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return NOT_MEASURED;

  const roundedSeconds = Math.round(seconds);
  const minutes = Math.floor(roundedSeconds / 60);
  const remainingSeconds = roundedSeconds % 60;

  if (minutes === 0) return `${remainingSeconds} second${remainingSeconds === 1 ? '' : 's'}`;
  if (remainingSeconds === 0) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return `${minutes} minute${minutes === 1 ? '' : 's'} ${remainingSeconds} second${remainingSeconds === 1 ? '' : 's'}`;
};

export const getPdfFillerTableData = (session: Session): Array<[string, number]> => {
  // #1306 metrics-only: the stored flat filler_counts is authoritative; there is no transcript to recount.
  // Only the counted words (um, uh, ah, you know) are fillers; the other saved keys are everyday words.
  const counts = readPersistedFillerCounts(session.filler_counts);
  if (counts === null) return [];
  return COUNTED_FILLER_KEYS.flatMap((key): Array<[string, number]> => {
    const count = counts[key] ?? 0;
    return count > 0 ? [[key.replace('_', ' '), count]] : [];
  });
};

const getSessionDateKey = (session: Pick<Session, 'created_at'>): string => {
  try {
    return format(parseISO(session.created_at), 'yyyyMMdd');
  } catch {
    return format(new Date(), 'yyyyMMdd');
  }
};

export const getSessionPdfFilename = (
  session: Session,
  _username: string = 'User',
  sessionsForDay: Session[] = []
): string => {
  const dateStr = getSessionDateKey(session);
  const sameDaySessions = [...sessionsForDay, session]
    .filter((candidate, index, arr) => arr.findIndex(item => item.id === candidate.id) === index)
    .filter(candidate => getSessionDateKey(candidate) === dateStr)
    .sort((a, b) => {
      const timeDelta = Date.parse(a.created_at) - Date.parse(b.created_at);
      return timeDelta !== 0 ? timeDelta : a.id.localeCompare(b.id);
    });
  const sessionNumber = Math.max(0, sameDaySessions.findIndex(candidate => candidate.id === session.id));

  return `SpeakSharp_session_${sessionNumber}_${dateStr}.pdf`;
};

/** WinAnsi-safe rendering of copy the UI writes with typographic characters. */
export const toPdfText = (value: string): string => value
  .replace(/\u2192/g, '->')
  .replace(/[\u2013\u2014]/g, '-')
  .replace(/[\u2018\u2019]/g, "'")
  .replace(/[\u201c\u201d]/g, '"');

const writePaginatedText = (
  doc: jsPDF,
  text: string,
  x: number,
  startY: number,
  maxWidth: number,
  lineHeight = 5,
  bottomMargin = 18
): number => {
  // jsPDF's built-in fonts are WinAnsi: a character outside that set does not render as itself, so the EXPORT
  // transliterates it rather than emitting a glyph the reader cannot see.
  const lines = doc.splitTextToSize(toPdfText(text), maxWidth);
  const pageHeight = (doc.internal as unknown as jsPDFInternal).pageSize.height;
  let y = startY;

  for (const line of lines) {
    if (y > pageHeight - bottomMargin) {
      doc.addPage();
      y = 22;
    }
    doc.text(line, x, y);
    y += lineHeight;
  }

  return y;
};

/**
 * Generates and saves the session PDF. Resolves `true` only once the file has been handed to the browser to save,
 * and `false` when generation failed (the failure is already shown to the person as a toast). #1258 (PM RETURN,
 * #1535): a caller must not report a download that did not happen — `session_pdf_downloaded` is emitted only on `true`.
 */
export const generateSessionPdf = async (
  session: Session,
  username: string = 'User',
  _isPro: boolean = false,
  sessionsForDay: Session[] = [],
  /** #1573: checked immediately before the file is handed to the browser. False → nothing saved. */
  stillCurrent?: () => boolean,
  /** Already-read saved results for this exact Focus take, never a re-evaluation or AI call. */
  focusCoverage?: SavedFocusPointsCoverage,
): Promise<boolean> => {
  try {
    toast.info("Generating PDF...", { id: 'pdf-gen' });
    const doc = new jsPDF();
    const metrics = getSessionAnalysisMetrics(session);
    // #1306 metrics-only: a metric shows iff its own value is persisted (metric-presence provenance).
    const derivedCell = (persistedIsRealNumber: boolean, render: () => string): string =>
      persistedIsRealNumber ? render() : NOT_MEASURED;
    const wordsCell = derivedCell(typeof session.total_words === 'number', () => `${metrics.wordCount}`);
    const wpmCell = derivedCell(typeof session.wpm === 'number', () => `${metrics.wpm} (${metrics.wpmLabel})`);
    // `clarity_score` is a legacy diagnostic shown only under the Custom focus, so the PDF does not mention it.
    // A saved snapshot that is missing, partial or all zero proves nothing about this take's pauses (pauseEvidence.ts).
    const pauses = hasValidPauseEvidence(session.pause_metrics) ? session.pause_metrics : undefined;
    const fillerCell = derivedCell(metrics.fillerCount !== null, () => metrics.fillerCount === 0 ? ZERO_FILLERS_COPY : `${metrics.fillerCount}`);

    // --- Header ---
    doc.setFontSize(20);
    doc.text('SpeakSharp Session Report', 14, 22);

    // --- Session Metadata ---
    doc.setFontSize(12);
    try {
      const sessionDate = format(parseISO(session.created_at), 'MMMM do, yyyy');
      doc.text(`Date: ${sessionDate}`, 14, 32);
    } catch (e) {
      doc.text(`Date: ${session.created_at}`, 14, 32);
    }
    doc.text(`Duration: ${formatDuration(session.duration)}`, 14, 42);
    if (session.title) {
      doc.text(`Session: ${session.title}`, 14, 50);
    }

    // --- Analytics ---
    doc.setFontSize(16);
    doc.text('Session Metrics', 14, 60); // #1548: single-session evidence, not Progress

    const analyticsData = [
      ['Metric', 'Value'],
      ['Total Words', wordsCell],
      ['Speaking Pace (WPM)', wpmCell],
      ['Total Filler Words', fillerCell],
      ['Transcription Mode', formatSessionRecordingMode(session)],
      ['Silence Percentage', formatOptionalNumber(pauses?.silencePercentage, value => `${value.toFixed(1)}%`)],
      ['Short Pauses (0.5-1.5s)', formatOptionalNumber(pauses?.transitionPauses, value => value.toString())],
      ['Long Pauses (>1.5s)', formatOptionalNumber(pauses?.extendedPauses, value => value.toString())],
      ['Longest Pause', formatOptionalNumber(pauses?.longestPause, value => `${value.toFixed(1)}s`)],
    ];

    autoTable(doc, {
      startY: 70,
      body: analyticsData,
      theme: 'striped',
      margin: { bottom: 18 },
      headStyles: { fillColor: [41, 128, 185] },
    });

    const tableData = getPdfFillerTableData(session);
    if (tableData.length > 0) {
      autoTable(doc, {
        startY: (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10,
        head: [['Filler Word', 'Frequency']],
        body: tableData,
        // Straight quotes: the PDF's built-in font has no curly ones.
        ...(namesUhOrAh(tableData.map(([word]) => word)) ? { foot: [[{ content: UH_AH_ESTIMATE_NOTE.replace(/[\u201c\u201d]/g, '"'), colSpan: 2 }]], showFoot: 'lastPage' as const,
          footStyles: { fillColor: false as const, textColor: 90, fontStyle: 'normal' as const } } : {}),
        theme: 'striped',
        margin: { bottom: 18 },
        headStyles: { fillColor: [22, 160, 133] },
      });
    }

    let contentY = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 12;
    const startSection = (title: string, requiredHeight: number): number => {
      if (contentY + requiredHeight > doc.internal.pageSize.height - 18) {
        doc.addPage();
        contentY = 22;
      }
      doc.setTextColor(0, 0, 0);
      doc.setFontSize(16);
      doc.text(title, 14, contentY);
      return contentY + 10;
    };

    // The same saved verdict provenance and action rules as the reopened Focus Points review.
    const isFocus = session.product === 'focus_points';
    const focus = focusCoverage?.kind === 'coverage' ? focusCoverage : null;
    const focusReview = isFocus && focus ? savedFocusReview(focus.points) : null;
    if (isFocus) {
      contentY = startSection('Focus Points results', 25);
      doc.setFontSize(10);
      if (focus) {
        const { verifiedDetected, verifiedCovered } = summarizeSavedMeaning(focus.points);
        const made = verifiedCovered ?? 0;
        contentY = writePaginatedText(doc, verifiedDetected === null ? 'Meaning unverified' : pointsMadeCopy(made, verifiedDetected - made, focus.total, '/'), 14, contentY, 180) + 3;
        for (const point of focus.points) {
          const verified = point.meaningVerified === true && point.status !== 'unavailable';
          const verdict = !verified ? 'Meaning unverified' : point.status === 'not_detected' ? 'Not detected' : point.partial ? 'Partly detected' : 'Detected';
          contentY = writePaginatedText(doc, `${verdict}: ${point.label}`, 14, contentY, 180) + 2;
        }
        contentY = writePaginatedText(doc, 'Detection is best effort. Not detected is not proof that a point was not spoken.', 14, contentY, 180) + 8;
      } else {
        contentY = writePaginatedText(doc, focusCoverage?.kind === 'none' ? 'Focus Points results were not saved for this take.' : 'Focus Points results could not be verified for this report.', 14, contentY, 180) + 8;
      }
    }

    // #1306 Step 3: the transcript page is included ONLY for a session the server states is `available`.
    //
    // The decision comes from resolveTranscriptView on the session's DETAIL row (the opened session, or the one
    // detail read a history-list download makes for THIS session — never the metrics-only list row) — the same resolver the
    // review surface uses. The PDF never refetches and never reconstructs text: an expired or not-captured
    // session simply has no transcript page, and a malformed row that still carries text after expiry is
    // suppressed here exactly as it is on screen. Reconstructing would export content past its retention.
    const transcriptView = resolveTranscriptView(session as { transcript_state?: string | null; transcript?: string | null });
    if (transcriptView.kind === 'available') {
      contentY = startSection('Transcript', 20);
      doc.setFontSize(10);
      // PAGINATED. The v2 contract permits up to 50,000 characters; handing every split line to one
      // `doc.text` call writes them all onto a single page, where the overflow is silently lost and the
      // footer overprints the body. writePaginatedText breaks pages at the bottom margin so the tail of a
      // long transcript actually reaches the exported artifact.
      contentY = writePaginatedText(doc, transcriptView.text, 14, contentY, 180) + 8;
    }

    // NO free-form AI coaching page. The exported report contains metrics + the ONE structured next action
    // (rendered from next_action_signal below). PO/Sam 2026-12-24: the older "Comparable Progress" page, which repeated an action
    // and a clear-delivery comparison the app no longer shows, is not exported.
    const naSignal = session.next_action_signal;
    const naValidated = naSignal ? validateNextActionSignal(naSignal) : null;
    if (isFocus) {
      contentY = startSection('Your Next Action', 25);
      doc.setFontSize(10);
      const action = focusReview?.action;
      if (action?.kind === 'focus_coverage') {
        for (const point of action.missed) {
          contentY = writePaginatedText(doc, `${point.label}: ${point.tip}`, 14, contentY, 180) + 3;
        }
        if (action.partly?.length) writePaginatedText(doc, `Finish the partly detected points: ${action.partly.join('; ')}.`, 14, contentY, 180);
      } else {
        writePaginatedText(doc, noFocusActionReason(focusReview, undefined) ?? 'No verified Focus Points action is available for this take.', 14, contentY, 180);
      }
    } else if (naValidated?.ok) {
      // The same pause step the review shows; its stored signal only says the pace was on track.
      const pause = session.product === 'open_mic' ? openMicNextAction(session) : null;
      const pauseCopy = pause?.kind === 'pause' ? savedNextActionCopy(pause) : null;
      const copy = pauseCopy ? { title: pauseCopy.title, body: pauseCopy.measure } : renderNextActionCopy(naValidated.value);
      contentY = startSection('Your Next Action', 28);
      doc.setFontSize(12);
      contentY = writePaginatedText(doc, copy.title, 14, contentY, 180) + 3;
      doc.setFontSize(10);
      writePaginatedText(doc, copy.body, 14, contentY, 180, 5);
    } else if (session.status === 'completed') {
      // #1306: a COMPLETED session MUST carry exactly one valid next action — its absence is a data-integrity
      // failure that the export records honestly, never hides.
      contentY = startSection('Your Next Action', 20);
      doc.setFontSize(10);
      writePaginatedText(doc, 'Data integrity error: this completed session is missing its next action.', 14, contentY, 180);
    }

    // --- Footer & Watermark ---
    const pageCount = (doc.internal as unknown as jsPDFInternal).getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);

      // Visible branding on every page, in reserved footer space rather than over the evidence.
      doc.setFontSize(10);
      doc.setTextColor(105, 105, 105);
      doc.text(PDF_WATERMARK_TEXT, doc.internal.pageSize.width / 2, doc.internal.pageSize.height - 10, { align: 'center' });
      doc.text(`Page ${i} of ${pageCount}`, 14, doc.internal.pageSize.height - 10);

      // Reset color for other potential elements
      doc.setTextColor(0, 0, 0);
    }

    // #1573 Codex P1 (review 5460913397; 4223029906): the login that asked for this PDF must still be the current one —
    // checked BEFORE any filename-bearing UI. After
    // a sign-out or account switch nothing is shown or saved, and the caller reports nothing.
    if (stillCurrent && !stillCurrent()) {
      toast.dismiss?.('pdf-gen');
      toast.dismiss?.('pdf-gen-name');
      return false;
    }

    const filename = getSessionPdfFilename(session, username, sessionsForDay);

    toast.info(`Saving as: ${filename}`, { id: 'pdf-gen-name' });

    // Use FileSaver.js (industry standard) for reliable cross-browser download
    const blob = doc.output('blob');
    saveAs(blob, filename);

    toast.success("PDF Downloaded!", { id: 'pdf-gen' });

    // --- E2E Verification Signal ---
    if (typeof window !== 'undefined') {
      document.body.setAttribute('data-pdf-token', 'watermarked');
      setTimeout(() => document.body.removeAttribute('data-pdf-token'), 5000);
    }
    return true;
  } catch (error: unknown) {
    logger.error({
      error,
      sessionId: session.id,
      message: error instanceof Error ? error.message : String(error)
    }, '[pdfGenerator] Error in PDF generation');
    toast.error('Failed to generate PDF report. Please try again.', { id: 'pdf-gen' });
    return false;
  }
};
