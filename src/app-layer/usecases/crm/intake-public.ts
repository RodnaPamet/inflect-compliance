/**
 * CRM intake, the public side (Inflect Business P03.1b): a prospect reads a
 * published form and submits it to `/api/crm-intake/<publicId>`.
 *
 * THE WORKSPACE IS THIS MODULE'S OUTPUT. The caller is nobody: no session, no
 * key, no workspace. The form's public id is the only thing that names the
 * workspace, read by its unique key with the global client (selecting a few
 * columns, never a caller-shaped filter); everything afterwards runs inside
 * `runInTenantContext` on the workspace the form belongs to, as the system
 * principal `system:crm-intake`, which holds nothing but CRM's lead-writing
 * path. A tenant, an owner or a source in the body is refused by the strict
 * schema, never read.
 *
 * Every answer the public sees is one of three: the form (GET), RECEIVED
 * (POST), or not found. A paused, archived or unknown form, and a workspace
 * that does not hold CRM now, all read "not found". RECEIVED says nothing
 * about which lead the submission joined.
 *
 * Exactly once, by the caller's own key: the same `submissionKey` on the same
 * form is the same submission. It is decided under a per-key advisory lock
 * and backed by the unique `(tenantId, formId, submissionKey)`, so a replay,
 * even a concurrent one, returns RECEIVED and writes nothing; the same key
 * with other content is a 409.
 *
 * Deduplication: an enquiry from a contact point (address, else number) that
 * already has an OPEN lead under the same person's name joins that lead as a
 * timeline fact. A shared mailbox used by two different names is two leads.
 * Decided under a per-contact lock, so two simultaneous enquiries from one
 * person make one lead.
 *
 * Assignment: the first member the version names who is ACTIVE and can work
 * leads NOW; nobody, and the lead waits in the review queue (no owner), with
 * the reason on its LEAD_CREATED fact.
 *
 * Consent: each ticked purpose writes a GRANTED fact for the contact point it
 * names, carrying the submission, the version and the hash of the words
 * agreed to. Nothing else in CRM can write a grant.
 */
import { createHash } from 'node:crypto';
import type { CrmContactChannel, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { RequestContext } from '@/app-layer/types';
import { buildSystemContext } from '@/app-layer/context-system';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { readHeldModules } from '@/lib/server/module-grants.server';
import { nameKey } from '@/lib/crm/normalize';
import {
    canonicalIntakePayload,
    CRM_CONSENT_CHANNEL_FIELD,
    CrmIntakeSubmissionSchema,
    intakeSubmissionProblem,
    readStoredConsents,
    readStoredFields,
    type CrmConsentChannel,
    type StoredIntakeConsent,
    type StoredIntakeField,
} from '@/lib/crm/intake-definition';
import { appendTimeline, crmEmailHash, crmName, crmPhoneHash, crmText } from './records';
import { CRM_OPEN_LEAD_STATUSES, insertCrmLead } from './leads';
import { membersWhoWorkLeads } from './intake-forms';
import { appendOptOutPushInTx } from './marketing-optout-push';

/** The principal every intake write is recorded under. */
export const CRM_INTAKE_PRINCIPAL = 'system:crm-intake';

/** The public's answer to an unknown, paused or archived form, or a workspace without CRM. */
function formNotFound() {
    return notFound('Not Found', { reason: 'CRM_INTAKE_FORM_NOT_FOUND' });
}

interface PublicForm {
    id: string;
    tenantId: string;
    status: string;
    publishedVersion: number | null;
    tenant: { id: string; slug: string; organizationId: string | null; deletedAt: Date | null };
}

/** The form by its public address, with the workspace that owns it, if that workspace holds CRM now. */
async function readPublicForm(publicId: string): Promise<PublicForm & { heldModules: Awaited<ReturnType<typeof readHeldModules>> }> {
    if (!/^cif_[A-Za-z0-9_-]{22}$/.test(publicId)) throw formNotFound();
    const form = await prisma.crmIntakeForm.findUnique({
        where: { publicId },
        select: {
            id: true,
            tenantId: true,
            status: true,
            publishedVersion: true,
            tenant: { select: { id: true, slug: true, organizationId: true, deletedAt: true } },
        },
    });
    if (!form || form.tenant.deletedAt) throw formNotFound();
    const heldModules = await readHeldModules(form.tenant);
    if (!heldModules.includes('CRM')) throw formNotFound();
    return { ...form, heldModules };
}

/** The context every intake write runs under: the form's workspace, the intake principal, CRM held. */
function intakeContext(form: PublicForm & { heldModules: Awaited<ReturnType<typeof readHeldModules>> }): RequestContext {
    return {
        ...buildSystemContext({
            tenantId: form.tenantId,
            tenantSlug: form.tenant.slug,
            job: 'crm-intake',
            principal: CRM_INTAKE_PRINCIPAL,
            heldModules: form.heldModules,
            permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
        }),
        actorType: 'SYSTEM',
    };
}

interface LiveVersion {
    id: string;
    number: number;
    fields: StoredIntakeField[];
    consents: StoredIntakeConsent[];
    sourceCode: string;
    assigneeUserIds: string[];
    defaultJurisdiction: string | null;
}

async function readLiveVersion(db: PrismaTx, ctx: RequestContext, form: PublicForm): Promise<LiveVersion> {
    if (form.status !== 'PUBLISHED' || form.publishedVersion === null) throw formNotFound();
    const row = await db.crmIntakeFormVersion.findFirst({
        where: { tenantId: ctx.tenantId, formId: form.id, number: form.publishedVersion },
        select: {
            id: true,
            number: true,
            fieldsJson: true,
            consentPurposesJson: true,
            sourceCode: true,
            assigneeUserIds: true,
            defaultJurisdiction: true,
        },
    });
    const fields = row ? readStoredFields(row.fieldsJson) : null;
    const consents = row ? readStoredConsents(row.consentPurposesJson) : null;
    // A version that does not re-read takes nothing: never a guess at its fields.
    if (!row || !fields || !consents) throw formNotFound();
    return {
        id: row.id,
        number: row.number,
        fields,
        consents,
        sourceCode: row.sourceCode,
        assigneeUserIds: row.assigneeUserIds,
        defaultJurisdiction: row.defaultJurisdiction,
    };
}

export interface PublicCrmIntakeForm {
    formVersion: number;
    fields: StoredIntakeField[];
    consents: { key: string; channel: CrmConsentChannel; label: string }[];
    defaultJurisdiction: string | null;
}

/** What a published form asks for. Never its title, its source, or who leads go to. */
export async function readPublishedCrmIntakeForm(publicId: string): Promise<PublicCrmIntakeForm> {
    const form = await readPublicForm(publicId);
    const ctx = intakeContext(form);
    const version = await runInTenantContext(ctx, (db) => readLiveVersion(db, ctx, form));
    return {
        formVersion: version.number,
        fields: version.fields,
        consents: version.consents.map(({ key, channel, label }) => ({ key, channel, label })),
        defaultJurisdiction: version.defaultJurisdiction,
    };
}

function sha256(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
}

async function lock(db: PrismaTx, key: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
}

/**
 * The open lead an enquiry joins: same contact point (address first, then
 * number) and the same person's name, both or neither given. The newest when
 * more than one fits.
 */
async function findOpenLeadFor(
    db: PrismaTx,
    ctx: RequestContext,
    contact: { emailHash: string | null; phoneHash: string | null },
    personNameKey: string | null,
): Promise<{ id: string } | null> {
    const contactWhere: Prisma.CrmLeadWhereInput = contact.emailHash
        ? { emailHash: contact.emailHash }
        : { phoneHash: contact.phoneHash };
    return db.crmLead.findFirst({
        where: {
            tenantId: ctx.tenantId,
            status: { in: [...CRM_OPEN_LEAD_STATUSES] },
            personNameKey,
            ...contactWhere,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
    });
}

export interface CrmIntakeReceipt {
    status: 'RECEIVED';
}

/**
 * Record a submission to a published form. Returns RECEIVED, the same for a
 * first submission, a replay and an enquiry that joined an open lead.
 */
export async function submitCrmIntake(publicId: string, body: unknown): Promise<CrmIntakeReceipt> {
    const parsed = CrmIntakeSubmissionSchema.safeParse(body);
    if (!parsed.success) {
        throw badRequest('The submission is not valid.', { reason: 'CRM_INTAKE_SUBMISSION_INVALID' });
    }
    const submission = parsed.data;
    const payloadHash = sha256(canonicalIntakePayload(submission));
    const form = await readPublicForm(publicId);
    const ctx = intakeContext(form);

    return runInTenantContext(ctx, async (db) => {
        // One submission per key, decided under the key's lock.
        await lock(db, `crm-intake:${ctx.tenantId}:${form.id}:${submission.submissionKey}`);
        const recorded = await db.crmIntakeSubmission.findFirst({
            where: { tenantId: ctx.tenantId, formId: form.id, submissionKey: submission.submissionKey },
            select: { payloadHash: true },
        });
        if (recorded) {
            if (recorded.payloadHash !== payloadHash) {
                throw new ConflictError('That submission key was already used for a different submission.', {
                    reason: 'CRM_INTAKE_KEY_REUSED',
                });
            }
            return { status: 'RECEIVED' as const };
        }

        const version = await readLiveVersion(db, ctx, form);
        if (submission.formVersion !== version.number) {
            throw new ConflictError('The form has changed. Reload it and submit again.', {
                reason: 'CRM_FORM_VERSION_CHANGED',
            });
        }
        const problem = intakeSubmissionProblem(submission, version.fields, version.consents);
        if (problem) throw badRequest('The submission is not valid.', { reason: problem });

        const f = submission.fields;
        const fields = {
            companyName: f.companyName,
            personName: f.personName,
            email: f.email,
            phone: f.phone,
            companyNumber: f.companyNumber,
            companyJurisdiction: (f.companyJurisdiction ?? '').trim() || version.defaultJurisdiction,
            message: f.message,
        };
        const emailHash = crmEmailHash(f.email);
        const phoneHash = crmPhoneHash(f.phone);
        if ((f.email ?? '').trim() && !emailHash) {
            throw badRequest('That e-mail address is not valid.', { reason: 'CRM_EMAIL_INVALID' });
        }
        if ((f.phone ?? '').trim() && !phoneHash) {
            throw badRequest('That phone number is not valid.', { reason: 'CRM_PHONE_INVALID' });
        }
        const personName = crmName(f.personName);
        const personNameKey = personName ? nameKey(personName) : null;

        // One lead per person and contact point, decided under the contact's lock.
        await lock(db, `crm-intake-contact:${ctx.tenantId}:${emailHash ?? phoneHash}`);
        const open = await findOpenLeadFor(db, ctx, { emailHash, phoneHash }, personNameKey);

        let leadId: string;
        let outcome: 'NEW_LEAD' | 'ADDED_TO_OPEN_LEAD';
        let assigned: string | null = null;
        if (open) {
            leadId = open.id;
            outcome = 'ADDED_TO_OPEN_LEAD';
        } else {
            const able = await membersWhoWorkLeads(db, ctx.tenantId, version.assigneeUserIds);
            assigned = able[0] ?? null;
            const { lead } = await insertCrmLead(db, ctx, fields, {
                source: 'FORM',
                ownerUserId: assigned,
                sourceCode: version.sourceCode,
                createdFacts: {
                    formId: form.id,
                    formVersion: version.number,
                    assignment: assigned
                        ? 'ASSIGNED'
                        : version.assigneeUserIds.length === 0
                          ? 'REVIEW_QUEUE_NO_ASSIGNEE_NAMED'
                          : 'REVIEW_QUEUE_NO_ASSIGNEE_ABLE',
                },
            });
            leadId = lead.id;
            outcome = 'NEW_LEAD';
        }

        const row = await db.crmIntakeSubmission.create({
            data: {
                tenantId: ctx.tenantId,
                formId: form.id,
                formVersionId: version.id,
                submissionKey: submission.submissionKey,
                payloadHash,
                outcome,
                leadId,
            },
            select: { id: true },
        });

        if (outcome === 'ADDED_TO_OPEN_LEAD') {
            await appendTimeline(db, ctx, {
                kind: 'ENQUIRY_RECEIVED',
                leadId,
                body: crmText(f.message),
                data: { formId: form.id, formVersion: version.number, submissionId: row.id, sourceCode: version.sourceCode },
            });
        }

        // Recorded as given. For an address somebody withdrew it is evidence only:
        // a withdrawal outranks every grant (`consentEligibility`).
        const grants: Prisma.CrmConsentEventCreateManyInput[] = [];
        for (const key of Object.keys(submission.consents).sort()) {
            const consent = version.consents.find((c) => c.key === key);
            if (!consent) continue;
            const field = CRM_CONSENT_CHANNEL_FIELD[consent.channel];
            const contactHash = field === 'email' ? emailHash : phoneHash;
            if (!contactHash) continue;
            grants.push({
                tenantId: ctx.tenantId,
                channel: consent.channel as CrmContactChannel,
                contactHash,
                purposeKey: consent.key,
                kind: 'GRANTED',
                source: 'FORM',
                submissionId: row.id,
                formVersionId: version.id,
                labelHash: consent.labelHash,
            });
        }
        if (grants.length > 0) await db.crmConsentEvent.createMany({ data: grants });
        if (grants.some((g) => g.channel === 'EMAIL')) {
            await appendOptOutPushInTx(db, ctx, { entityType: 'CrmIntakeSubmission', entityId: row.id, channel: 'EMAIL' });
        }

        await logEvent(db, ctx, {
            action: 'CRM_INTAKE_RECEIVED',
            entityType: 'CrmIntakeSubmission',
            entityId: row.id,
            details: 'Intake form submission received',
            detailsJson: {
                category: 'custom',
                event: 'crm_intake_received',
                formId: form.id,
                formVersion: version.number,
                outcome,
                leadId,
                consentPurposes: grants.map((g) => g.purposeKey),
                ...(outcome === 'NEW_LEAD' ? { ownerUserId: assigned } : {}),
            },
        });
        return { status: 'RECEIVED' as const };
    });
}
