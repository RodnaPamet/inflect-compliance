/**
 * The shape of a purpose a file is sent in pieces for, and of a door that
 * offers one.
 *
 * A purpose's rules live beside the ordinary upload they belong to; a door
 * (`UploadDoor`) carries the rules of what it offers, so its routes can reach
 * no other purpose's.
 *
 * @module app-layer/services/stored-upload-rules
 */
import type { StoredUpload } from '@prisma/client';
import type { z } from 'zod';
import type { PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import type { StoredUploadPurpose, StoredUploadResultKind } from '@/lib/upload/stored-upload';
import type { RequestContext } from '../types';
import type { StoredBytes } from './written-file';

/** What an upload is about: the record it names and what the person wrote beside the file. */
export interface UploadSubject {
    readonly targetId: string | null;
    readonly details: unknown;
}

export interface UploadRecorded {
    readonly recordId: string;
    readonly kind: StoredUploadResultKind;
    /** An older record already holds the same bytes, so the copy just sent is not needed. */
    readonly bytesRedundant: boolean;
}

export interface UploadPurposeRules {
    /** The file is an archive: unpacking it takes at least its own size again, while it is still there. */
    readonly isUnpacked?: boolean;
    /** What else is asked before the first piece, and not again. */
    mayStart?(ctx: RequestContext): Promise<void>;
    accepts(file: { name: string; type: string }): boolean;
    /** The permission and the target. Asked at every request and again when the file is recorded. */
    authorize(ctx: RequestContext, subject: UploadSubject, surface: { method: string; path: string }): Promise<void>;
    /**
     * Ask it once more as the whole file is taken, in that transaction and
     * holding whatever a person could close meanwhile. For a purpose whose
     * record refuses to close while a file that has arrived is being saved: each
     * then sees the other. Left out, `authorize` is enough.
     */
    assertTakenInTx?(db: PrismaTx, ctx: RequestContext, subject: UploadSubject): Promise<void>;
    record(db: PrismaTx, ctx: RequestContext, subject: UploadSubject, stored: StoredBytes): Promise<UploadRecorded>;
    /** What follows the commit. Safe to repeat. */
    after(ctx: RequestContext, subject: UploadSubject, recorded: Pick<UploadRecorded, 'recordId' | 'kind'>): Promise<void>;
    /**
     * The uploader as they stand now, for the finishing job; `null` once they
     * may send nothing. Left out, an active member with their own role
     * (`resolveMemberContext`).
     */
    uploader?(who: { tenantId: string; userId: string; job: string; discriminator: string }): Promise<RequestContext | null>;
}

/** One place uploads are offered: which purposes, to whom, and where a local store's parts are sent. */
export interface UploadDoor {
    readonly purposes: Readonly<Partial<Record<StoredUploadPurpose, UploadPurposeRules>>>;
    /**
     * Who may use this door at all, before what a file is for is asked. A person
     * who may no longer send still comes through it to cancel what they began.
     */
    assertMayEnter(ctx: RequestContext): void | Promise<void>;
    partPath(ctx: RequestContext, uploadId: string, partNumber: number): string;
}

export function subjectOf(row: Pick<StoredUpload, 'targetId' | 'uploadDetails'>): UploadSubject {
    return { targetId: row.targetId, details: row.uploadDetails ? JSON.parse(row.uploadDetails) : null };
}

/** The record a purpose names. The database refuses a row without one. */
export function targetOf(subject: UploadSubject): string {
    if (!subject.targetId) throw notFound('Upload not found');
    return subject.targetId;
}

export const detailsOf = <T>(schema: z.ZodType<T>, subject: UploadSubject): T => schema.parse(subject.details ?? {});
