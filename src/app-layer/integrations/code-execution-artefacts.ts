/**
 * A RUN'S CODE ARTEFACTS: the files its `run_code` calls left in `/work/out`
 * (agent code execution, Step 3, `docs/agent-code-execution-design.md`,
 * "Data out"). The ONE writer of `AgentRunCodeArtefact`.
 *
 * Stored ENCRYPTED (Epic B: `codeFileName`, `codeFileContent`) through the
 * caller's tenant transaction, so RLS binds every write and read to the run's
 * own tenant. An artefact is never Evidence by itself: attaching one goes
 * through the existing evidence proposal, which a person approves (Step 5).
 *
 * `/work/out` persists across a run's calls (a notebook), so a later call
 * reads back the files an earlier one wrote. A file this run already stored
 * with the same name and the same bytes is NOT stored again: the call names
 * the artefact it already has.
 *
 * @module app-layer/integrations/code-execution-artefacts
 */
import type { PrismaTx } from '@/lib/db-context';

/** One file to store, as the read-back returned it. */
export interface CodeArtefactInput {
    readonly name: string;
    readonly content: Buffer;
    readonly size: number;
    readonly sha256: string;
}

/** What the tool result says about one stored (or already held) file. */
export interface StoredCodeArtefact {
    readonly artefactId: string;
    readonly name: string;
    readonly size: number;
    readonly sha256: string;
    /** False when the run already held this file, unchanged, from an earlier call. */
    readonly newlyStored: boolean;
}

/** How many of a run's artefacts the dedupe read considers: one more than a run could reasonably hold. */
const RUN_ARTEFACT_READ_CAP = 500;

/**
 * Store one call's read-back files for the run, skipping those it already holds.
 * The caller's transaction is bound to the run's tenant.
 */
export async function storeCodeArtefacts(
    db: PrismaTx,
    input: {
        readonly tenantId: string;
        readonly runId: string;
        readonly stepSeq: number | null;
        readonly files: readonly CodeArtefactInput[];
    },
): Promise<StoredCodeArtefact[]> {
    if (input.files.length === 0) return [];
    const held = await db.agentRunCodeArtefact.findMany({
        where: { tenantId: input.tenantId, runId: input.runId, sha256: { in: input.files.map((f) => f.sha256) } },
        select: { id: true, codeFileName: true, sha256: true },
        orderBy: { createdAt: 'asc' },
        take: RUN_ARTEFACT_READ_CAP,
    });
    const out: StoredCodeArtefact[] = [];
    for (const f of input.files) {
        const same = held.find((h) => h.sha256 === f.sha256 && h.codeFileName === f.name);
        if (same) {
            out.push({ artefactId: same.id, name: f.name, size: f.size, sha256: f.sha256, newlyStored: false });
            continue;
        }
        const row = await db.agentRunCodeArtefact.create({
            data: {
                tenantId: input.tenantId,
                runId: input.runId,
                stepSeq: input.stepSeq,
                codeFileName: f.name,
                codeFileContent: f.content.toString('base64'),
                byteSize: f.size,
                sha256: f.sha256,
            },
            select: { id: true },
        });
        out.push({ artefactId: row.id, name: f.name, size: f.size, sha256: f.sha256, newlyStored: true });
    }
    return out;
}

/** One stored artefact, decoded. */
export interface CodeArtefact {
    readonly id: string;
    readonly runId: string;
    readonly stepSeq: number | null;
    readonly name: string;
    readonly content: Buffer;
    readonly size: number;
    readonly sha256: string;
    readonly createdAt: Date;
}

/** A run's artefacts, oldest first, at most `limit`. RLS keeps another tenant's out of sight. */
export async function listCodeArtefacts(
    db: PrismaTx,
    input: { readonly tenantId: string; readonly runId: string; readonly limit?: number },
): Promise<CodeArtefact[]> {
    const rows = await db.agentRunCodeArtefact.findMany({
        where: { tenantId: input.tenantId, runId: input.runId },
        orderBy: { createdAt: 'asc' },
        take: Math.min(input.limit ?? 100, RUN_ARTEFACT_READ_CAP),
        select: {
            id: true,
            runId: true,
            stepSeq: true,
            codeFileName: true,
            codeFileContent: true,
            byteSize: true,
            sha256: true,
            createdAt: true,
        },
    });
    return rows.map((r) => ({
        id: r.id,
        runId: r.runId,
        stepSeq: r.stepSeq,
        name: r.codeFileName,
        content: Buffer.from(r.codeFileContent, 'base64'),
        size: r.byteSize,
        sha256: r.sha256,
        createdAt: r.createdAt,
    }));
}
