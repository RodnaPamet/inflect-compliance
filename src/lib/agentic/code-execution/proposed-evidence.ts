/**
 * The payload of an EVIDENCE proposal: one of a code run's files, asked to
 * become Evidence (agent code execution, Step 5).
 *
 * A person composes it on the run page; nothing an agent sends reaches it (no
 * propose tool queues the kind). It names the file by its artefact id AND its
 * SHA-256, so approval can refuse a file that is no longer the one the reviewer
 * was shown. The file's bytes are never in the payload: approval re-reads them
 * from the encrypted artefact store.
 *
 * Pure and client-safe, so the review surfaces can read the stored payload.
 *
 * @module lib/agentic/code-execution/proposed-evidence
 */
import { z } from 'zod';

/** The most controls one proposal may name. */
export const PROPOSED_EVIDENCE_MAX_CONTROLS = 20;

/** The longest title and description, the evidence form's own bounds. */
export const PROPOSED_EVIDENCE_TITLE_MAX = 300;
export const PROPOSED_EVIDENCE_DESCRIPTION_MAX = 5000;

export const ProposedEvidenceSchema = z
    .object({
        runId: z.string().min(1).max(64),
        artefactId: z.string().min(1).max(64),
        fileName: z.string().min(1).max(255),
        byteSize: z.number().int().positive(),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        title: z.string().trim().min(1).max(PROPOSED_EVIDENCE_TITLE_MAX),
        description: z.string().max(PROPOSED_EVIDENCE_DESCRIPTION_MAX).nullable(),
        controlIds: z.array(z.string().min(1).max(64)).max(PROPOSED_EVIDENCE_MAX_CONTROLS),
    })
    .strict();

export type ProposedEvidence = z.infer<typeof ProposedEvidenceSchema>;

/** A stored EVIDENCE payload, or null when it does not read. */
export function readProposedEvidence(payloadJson: string): ProposedEvidence | null {
    let raw: unknown;
    try {
        raw = JSON.parse(payloadJson);
    } catch {
        return null;
    }
    const parsed = ProposedEvidenceSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}
