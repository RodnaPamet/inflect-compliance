/**
 * Holding a drafted verdict to its citations (#6288). Pure.
 *
 * A citation counts only when its passage was one this call was sent and its
 * quote is found in that passage's stored text (whitespace, case and quote
 * marks folded; the prompt's escaping undone). A MET or PARTIAL verdict with
 * no citation that counts is lowered to NO_EVIDENCE, and the item says so:
 * the evaluation never claims evidence it cannot point to.
 *
 * @module app-layer/ai/nis2-external-evaluation/citations
 */
import { sanitizePlainText } from '@/lib/security/sanitize';
import { LIMITS, type ItemVerdict, type ItemVerdictReason, type ModelAnswer } from './types';

/** A passage as the check needs it: the stored text and where it came from. */
export interface CitablePassage {
    readonly fileId: string;
    readonly fileName: string;
    readonly page: number | null;
    readonly sectionPath: string | null;
    readonly text: string;
}

export interface VerifiedCitation {
    readonly fileId: string;
    readonly fileName: string;
    readonly page: number | null;
    readonly sectionPath: string | null;
    readonly quote: string;
}

export interface CheckedAnswer {
    readonly verdict: ItemVerdict;
    readonly verdictReason: ItemVerdictReason | null;
    /** The model's verdict, when the check changed it. */
    readonly modelVerdict: string | null;
    readonly rationale: string;
    readonly gap: string;
    readonly remediation: string[];
    readonly citations: VerifiedCitation[];
    readonly citationsDropped: number;
}

function unescape(text: string): string {
    return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/** Fold what a faithful quote may differ in: whitespace, case, quote marks, dashes. */
export function foldForMatch(text: string): string {
    return unescape(text)
        .replace(/[‘’‚‛]/g, "'")
        .replace(/[“”„‟]/g, '"')
        .replace(/[‐-―−]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function clean(text: string, max: number): string {
    return sanitizePlainText(text).replace(/\s+/g, ' ').trim().slice(0, max);
}

export function checkAnswer(answer: ModelAnswer, passages: ReadonlyMap<string, CitablePassage>): CheckedAnswer {
    const verified: VerifiedCitation[] = [];
    const seen = new Set<string>();
    let dropped = 0;
    for (const c of answer.citations) {
        const passage = passages.get(c.passage.trim());
        const quote = foldForMatch(c.quote);
        const ok =
            passage !== undefined &&
            quote.length >= LIMITS.quoteMin &&
            quote.length <= LIMITS.quoteMax * 2 &&
            foldForMatch(passage.text).includes(quote);
        if (!ok) {
            dropped += 1;
            continue;
        }
        const key = `${c.passage.trim()}|${quote}`;
        if (seen.has(key) || verified.length >= LIMITS.citations) continue;
        seen.add(key);
        verified.push({
            fileId: passage.fileId,
            fileName: passage.fileName,
            page: passage.page,
            sectionPath: passage.sectionPath,
            quote: clean(unescape(c.quote), LIMITS.quoteMax),
        });
    }

    const claimsEvidence = answer.verdict === 'MET' || answer.verdict === 'PARTIAL';
    const lowered = claimsEvidence && verified.length === 0;
    return {
        verdict: lowered ? 'NO_EVIDENCE' : answer.verdict,
        verdictReason: lowered ? 'NO_VERIFIED_CITATION' : null,
        modelVerdict: lowered ? answer.verdict : null,
        rationale: clean(answer.rationale, LIMITS.rationale),
        gap: clean(answer.gap, LIMITS.gap),
        remediation: answer.remediation
            .map((s) => clean(s, LIMITS.remediationStep))
            .filter((s) => s.length > 0)
            .slice(0, LIMITS.remediationSteps),
        // A NO_EVIDENCE answer cites nothing, whatever the model sent.
        citations: answer.verdict === 'NO_EVIDENCE' ? [] : verified,
        citationsDropped: dropped,
    };
}
