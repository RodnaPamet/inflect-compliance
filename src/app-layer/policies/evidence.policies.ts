/**
 * Evidence authorization gates — custom-role aware (R5-P2 #6).
 *
 * The generic assertCanRead/Write from `common.ts` read `ctx.permissions`,
 * which `tenant-context` computes from a custom role's BASE role — so a custom
 * role that restricts evidence (`evidence.edit:false` on an ADMIN base) still
 * passed the coarse gate. These consult `ctx.appPermissions.evidence.*`, the
 * custom-role-resolved grants (the same shape the imports route already reads).
 *
 * Note: the evidence PermissionSet is `{ view, upload, edit, download }`. There
 * is no evidence-level `approve`/`delete` sub-grant, so REVIEW (approve/reject)
 * and removal stay on the coarse ADMIN tier (`assertCanAdmin`), with the nearest
 * grant beside it: `view` to review, `edit` to delete, restore or purge.
 */
import { RequestContext } from '../types';
import { forbidden } from '@/lib/errors/types';

export function assertCanReadEvidence(ctx: RequestContext): void {
    if (!ctx.appPermissions.evidence.view) {
        throw forbidden('You do not have permission to view evidence.');
    }
}

/**
 * The same answer as `assertCanReadEvidence`, for a read of ANOTHER record that
 * names evidence among other things: that record is still served, and its
 * evidence is left out rather than refused with it.
 */
export function canReadEvidence(ctx: RequestContext): boolean {
    return ctx.appPermissions.evidence.view;
}

/**
 * Take the bytes of a file, on whichever path they leave: the register's own
 * download and preview, and any bundle or export that carries them.
 */
export function assertCanDownloadEvidence(ctx: RequestContext): void {
    assertCanReadEvidence(ctx);
    if (!ctx.appPermissions.evidence.download) {
        throw forbidden('You do not have permission to download evidence.');
    }
}

/** Create / edit an evidence record (TEXT/LINK body, metadata, owner, tags). */
export function assertCanEditEvidence(ctx: RequestContext): void {
    if (!ctx.appPermissions.evidence.edit) {
        throw forbidden('You do not have permission to edit evidence.');
    }
}

/** Upload / replace the bytes behind a FILE evidence. */
export function assertCanUploadEvidence(ctx: RequestContext): void {
    if (!ctx.appPermissions.evidence.upload) {
        throw forbidden('You do not have permission to upload evidence.');
    }
}

/**
 * Search the TEXT of evidence files by meaning (`search_knowledge`, document
 * parsing Phase 2.1). Never wider than reading the file itself: the evidence
 * view AND download grants, and the write tier — because a read-tier member
 * may download only files linked to a control or an evidence request
 * (`memberHolderRule` in `usecases/evidence.ts`), a per-row rule a search
 * cannot apply without letting unreadable files crowd the hits. A read-tier
 * caller is therefore not searched over evidence files at all.
 */
export function assertCanSearchEvidenceFileText(ctx: RequestContext): void {
    assertCanDownloadEvidence(ctx);
    if (!ctx.permissions.canWrite) {
        throw forbidden('Searching evidence file text needs the write tier; read access covers linked evidence only.');
    }
}
