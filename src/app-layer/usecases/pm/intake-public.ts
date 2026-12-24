/**
 * The PM module's public intake forms (Islestone module A9b; Islestone's
 * `usecases/intake-public.ts`, sub-phase 2.6b, same licensor; its owner
 * decisions 86, 88, 89 and 98; decisions 823 and 848 here).
 *
 * A form published for "anyone with the link" is reached at
 * `/pm-forms/<publicId>` by someone with no session and no membership.
 * Everything here is built so that link reveals nothing and costs its abuser
 * something:
 *
 * - **Resolution without disclosure.** `resolvePublicIntakeForm` reads one
 *   narrow row under `runWithoutRls({ reason: 'pm-public-intake-resolve' })`
 *   (this surface's one bypass) and answers `null`, which every caller turns
 *   into one identical 404, for an unknown id, a members' form, an unpublished
 *   or archived form, an archived or deleted project, a project with intake
 *   off, a deleted workspace, a workspace that does not hold PM in full now,
 *   and a deployment with public forms closed (`isPmPublicIntakeOpen`).
 *   Everything after it runs in `runInPmContext` for the workspace it found,
 *   as that workspace's system user (`buildTenantSystemJobContext`): a request
 *   from outside is written for nobody.
 * - **Bot defence, all in-house (decision 848).** The page embeds a signed
 *   form token (`issueFormToken`): the submit refuses one older than a day,
 *   younger than three seconds, for another form or an older version of this
 *   one; its nonce makes at most one request (a unique column, so a replay
 *   fails inside the insert's own transaction). The browser solves a small
 *   proof-of-work bound to the token. A filled trap field answers the success
 *   screen and stores nothing. The per-IP limits and the size cap are the
 *   route's (`src/lib/pm/intake/public/http.ts`); the daily caps are counted
 *   here from the database under the form's row lock, because an in-memory
 *   limiter forgets on every deploy.
 * - **The requester (Islestone's decision 89).** The form may ask for a name
 *   and an address (personal data, encrypted by the manifest; the address
 *   matched through its keyed hash). Ticking "Email me about this request"
 *   sends ONE email asking them to confirm the address (at most one per
 *   address per form per day, by the outbox's dedupe key); notices are sent
 *   only after they press the button on the confirmation page, which opens only
 *   for a link that still works (`intakeConfirmLinkOpens`). An address
 *   confirmed once on a form is not asked again on that form.
 * - **Blocked senders (A9c).** An address the project or the workspace blocks
 *   is asked for in the submit's transaction, before the daily caps, and
 *   answered as if its request had been taken; nothing is stored or sent.
 *
 * Audit entries name ids, the channel and booleans, never a name, address,
 * title, text or answer.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';

import { z } from 'zod';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { appLink } from '@/app-layer/notifications/app-link';
import { enqueueEmail } from '@/app-layer/notifications/enqueue';
import { IntakeEmailRepository } from '@/app-layer/repositories/pm/IntakeEmailRepository';
import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';
import { runWithoutRls } from '@/lib/db/rls-middleware';
import { AppError, ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { resolveLocale, type Locale } from '@/lib/locale-constants';
import { runInPmContext } from '@/lib/pm/db-context';
import { compilePublicIntakeRequestSchema, readDefinition, type IntakeAnswer, type IntakeFormDefinition } from '@/lib/pm/intake/form-definition';
import { publicIntakeConfirmPath } from '@/lib/pm/intake/paths';
import { isPmPublicIntakeOpen } from '@/lib/pm/intake/public-switch';
import { issueFormToken, verifyFormToken, verifyProofOfWork } from '@/lib/pm/intake/public/form-token';
import { publicFormNotFound } from '@/lib/pm/intake/public/not-found';
import { intakeReference } from '@/lib/pm/intake/reference';
import { requesterAddressHash } from '@/lib/pm/intake/requester-address';
import { cleanRequesterName } from '@/lib/pm/intake/requester-name';
import { readHeldModules, type ModuleGrantTenant } from '@/lib/server/module-grants.server';

import { recordAutomationEvent } from './automation-events';
import { ringIntakeReceived } from './bells';
import { cleanText, cleanTitle, enqueueRequesterNotices, storedAnswersOf } from './intake-request';
import { inIntakeWriteQueue } from './intake-write-queue';

/** A form's public id: 16 random bytes, base64url (`createIntakeForm`). */
const PUBLIC_ID = /^[A-Za-z0-9_-]{22}$/;
/** A confirmation link's token: 32 random bytes, base64url. */
const CONFIRM_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** The window a daily cap counts over: the last 24 hours. */
const CAP_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Public requests one workspace takes across its forms in 24 hours. */
export const WORKSPACE_PUBLIC_DAILY_CAP = 2_000;
/** A confirmation link works this long after the request was sent. */
export const CONFIRM_LINK_DAYS = 7;

/** Whether a public link works in this workspace: it is live and holds PM in full now (never read-only). */
async function workspaceTakesPublicIntake(tenant: ModuleGrantTenant & { deletedAt: Date | null }): Promise<boolean> {
    return tenant.deletedAt === null && (await readHeldModules(tenant)).includes('PM');
}

const publicTenantSelect = { id: true, slug: true, organizationId: true, deletedAt: true, defaultLocale: true } as const;

export interface ResolvedPublicForm {
    id: string;
    tenantId: string;
    tenantSlug: string;
    /** The workspace's language: the page's and the emails'. */
    locale: Locale;
    projectId: string;
    projectKeyPrefix: string;
    name: string;
    definition: IntakeFormDefinition;
    definitionVersion: number;
    dailyCap: number;
}

/**
 * The open public form a link names, or `null` for every other case (see the
 * file's header). One indexed read on the global unique `publicId`, then the
 * module grant.
 */
export async function resolvePublicIntakeForm(publicId: string): Promise<ResolvedPublicForm | null> {
    if (!isPmPublicIntakeOpen()) return null;
    if (typeof publicId !== 'string' || !PUBLIC_ID.test(publicId)) return null;
    const f = await runWithoutRls({ reason: 'pm-public-intake-resolve' }, (db) =>
        db.intakeForm.findUnique({
            where: { publicId },
            select: {
                id: true,
                tenantId: true,
                projectId: true,
                name: true,
                access: true,
                publishedAt: true,
                archivedAt: true,
                definitionJson: true,
                definitionVersion: true,
                dailyCap: true,
                project: { select: { archivedAt: true, deletedAt: true, keyPrefix: true, intake: { select: { enabled: true } } } },
                tenant: { select: publicTenantSelect },
            },
        }),
    );
    if (
        !f ||
        f.access !== 'PUBLIC' ||
        f.publishedAt === null ||
        f.archivedAt !== null ||
        f.project.archivedAt !== null ||
        f.project.deletedAt !== null ||
        f.project.intake?.enabled !== true ||
        !(await workspaceTakesPublicIntake(f.tenant))
    ) {
        return null;
    }
    return {
        id: f.id,
        tenantId: f.tenantId,
        tenantSlug: f.tenant.slug,
        locale: resolveLocale(f.tenant.defaultLocale),
        projectId: f.projectId,
        projectKeyPrefix: f.project.keyPrefix,
        name: f.name,
        definition: readDefinition(f.definitionJson),
        definitionVersion: f.definitionVersion,
        dailyCap: f.dailyCap,
    };
}

/** What the public page renders: the form's own published text, the language it is shown in and a fresh signed token. Nothing else about the workspace. */
export interface PublicIntakeFormView {
    publicId: string;
    name: string;
    definition: IntakeFormDefinition;
    locale: Locale;
    token: string;
}

/**
 * The public form's view. A field's custom field is the workspace's own
 * wiring, so its id is left out of what the page receives.
 */
export async function getPublicIntakeForm(publicId: string): Promise<PublicIntakeFormView | null> {
    const form = await resolvePublicIntakeForm(publicId);
    if (!form) return null;
    const definition = { ...form.definition, fields: form.definition.fields.map((f) => ({ ...f, customFieldId: null })) };
    return { publicId, name: form.name, definition, locale: form.locale, token: issueFormToken(publicId, form.definitionVersion) };
}

const EnvelopeSchema = z
    .object({
        /** The signed form token the page embedded. */
        token: z.string().min(1).max(200),
        /** The proof-of-work's counter (`src/lib/pm/intake/pow.ts`). */
        proof: z.number().int().nonnegative(),
        /** The trap: a person never sees or fills it. */
        website: z.string().max(500).optional(),
        /** The request itself, validated by the form's own compiled schema. */
        request: z.unknown(),
    })
    .strict();

/**
 * What the success screen says about email: nothing asked (`NONE`), "confirm
 * your address from the email we sent" (`CONFIRM_PENDING`; at most one email
 * per address per form per day, so a second request that day is confirmed by
 * the first one's link), or "you will get updates" (`CONFIRMED`: the address
 * was confirmed on this form before).
 */
export type PublicIntakeUpdates = 'NONE' | 'CONFIRM_PENDING' | 'CONFIRMED';

export interface PublicIntakeReceipt {
    reference: string;
    confirmation: string;
    updates: PublicIntakeUpdates;
}

function tokenRefused(): AppError {
    return new AppError('This form could not be sent. Reload the page and try again.', 'FORM_TOKEN_REFUSED', 400);
}

function formResting(): AppError {
    return new AppError('This form is not taking requests right now. Try again later.', 'FORM_RESTING', 429);
}

function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

function sha256Hex(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

const REFERENCE_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** A reference no request has, in the alphabet of a real one (an id's last characters), so the trap's and a blocked sender's answers read like any other. */
function trapReference(): string {
    return Array.from({ length: 8 }, () => REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)]).join('');
}

/**
 * Take one request through a public form. The route has already applied the
 * per-IP limits, the cross-site refusal and the size cap.
 */
export async function submitPublicIntakeRequest(publicId: string, raw: unknown, now: Date = new Date()): Promise<PublicIntakeReceipt> {
    const form = await resolvePublicIntakeForm(publicId);
    if (!form) throw publicFormNotFound();

    const envelope = EnvelopeSchema.safeParse(raw);
    if (!envelope.success) throw badRequest('The request is not valid.');
    const { token, proof, website, request } = envelope.data;

    const check = verifyFormToken(token, publicId, form.definitionVersion, now.getTime());
    if (!check.ok) {
        if (check.reason === 'STALE_FORM') {
            throw new ConflictError('This form changed since the page was opened. Reload the page to see it.', { reason: 'FORM_CHANGED' });
        }
        throw tokenRefused();
    }
    if (!verifyProofOfWork(token, proof)) throw tokenRefused();

    // The trap: the success screen, and nothing stored.
    if (website !== undefined && website.trim() !== '') {
        const claimed = (request ?? {}) as { requesterEmail?: unknown; wantsUpdates?: unknown };
        return {
            reference: trapReference(),
            confirmation: form.definition.confirmation,
            updates: claimed.wantsUpdates === true && typeof claimed.requesterEmail === 'string' && claimed.requesterEmail.length > 0 ? 'CONFIRM_PENDING' : 'NONE',
        };
    }

    const parsed = compilePublicIntakeRequestSchema(form.definition).safeParse(request);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw badRequest(issue?.message ?? 'The request is not valid.', { issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })) });
    }
    const input = parsed.data as {
        title: string;
        body?: string;
        answers: Partial<Record<string, IntakeAnswer>>;
        requesterName?: string;
        requesterEmail?: string;
        wantsUpdates?: boolean;
    };
    const name = cleanRequesterName(input.requesterName);
    const address = input.requesterEmail ? input.requesterEmail.trim() : null;
    const addressHash = address ? requesterAddressHash(address) : null;
    // The compiled schema refuses updates without an address (and a CHECK holds it).
    const updatesRequested = input.wantsUpdates === true;

    const ctx = await buildTenantSystemJobContext({ tenantId: form.tenantId, tenantSlug: form.tenantSlug, job: 'pm-intake-public-submit' });
    // The workspace's public submits take their turn in this process first
    // (`intake-write-queue.ts`): both daily caps are counted in the
    // transaction, and a waiter must not hold a connection.
    const created = await inIntakeWriteQueue(`public-submit:${form.tenantId}`, () =>
        runInPmContext(ctx, async (db) => {
            // The daily caps, counted under the form's row lock so two submits
            // count one after the other.
            if (!(await IntakeRepository.lockForm(db, ctx, form.id))) throw publicFormNotFound();
            let confirmedBefore = false;
            if (updatesRequested && addressHash) confirmedBefore = await IntakeRepository.addressConfirmedOnForm(db, ctx, form.id, addressHash);
            const updates: PublicIntakeUpdates = !updatesRequested ? 'NONE' : confirmedBefore ? 'CONFIRMED' : 'CONFIRM_PENDING';
            // A blocked sender (A9c) is answered like the trap: what a taken
            // request would have answered, with nothing stored or sent.
            if (addressHash && (await IntakeEmailRepository.isBlocked(db, ctx, form.projectId, addressHash))) return { reference: trapReference(), updates };
            const since = new Date(now.getTime() - CAP_WINDOW_MS);
            if ((await IntakeRepository.countFormRequestsSince(db, ctx, form.id, since)) >= form.dailyCap) throw formResting();
            if ((await IntakeRepository.countChannelSince(db, ctx, 'PUBLIC_FORM', since)) >= WORKSPACE_PUBLIC_DAILY_CAP) throw formResting();

            const confirmToken = updatesRequested && !confirmedBefore ? randomBytes(32).toString('base64url') : null;
            const stored = storedAnswersOf(form.definition, input.answers);

            let row;
            try {
                row = await IntakeRepository.createRequest(db, ctx, {
                    projectId: form.projectId,
                    channel: 'PUBLIC_FORM',
                    formId: form.id,
                    formDefinitionVersion: form.definitionVersion,
                    title: cleanTitle(input.title),
                    requestBody: cleanText(input.body),
                    answersJson: stored.length > 0 ? JSON.stringify(stored) : null,
                    requesterUserId: null,
                    requesterDisplayName: name,
                    requesterAddress: address,
                    requesterAddressHash: addressHash,
                    updatesRequested,
                    updatesConfirmedAt: confirmedBefore ? now : null,
                    confirmTokenHash: confirmToken ? sha256Hex(confirmToken) : null,
                    formTokenNonce: check.nonce,
                });
            } catch (err) {
                // The form token's nonce is unique per workspace: this token already made a request.
                if (isUniqueViolation(err)) throw new ConflictError('This form was already sent. Reload the page to send another request.', { reason: 'FORM_ALREADY_SENT' });
                throw err;
            }
            await logEvent(db, ctx, {
                action: 'INTAKE_REQUEST_RECEIVED',
                entityType: 'IntakeRequest',
                entityId: row.id,
                details: `Request received in project ${form.projectKeyPrefix} through public form ${form.id}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'IntakeRequest', operation: 'created', summary: 'INTAKE_REQUEST_RECEIVED' },
                metadata: {
                    projectId: form.projectId,
                    channel: 'PUBLIC_FORM',
                    formId: form.id,
                    formDefinitionVersion: form.definitionVersion,
                    updatesRequested,
                    addressConfirmedBefore: confirmedBefore,
                },
            });
            recordAutomationEvent(db, ctx, {
                event: 'INTAKE_REQUEST_RECEIVED',
                entityId: row.id,
                stableKey: row.id,
                data: { projectId: form.projectId, channel: 'PUBLIC_FORM', status: 'PENDING', formId: form.id, workItemId: null, declineReason: null },
            });
            ringIntakeReceived(db, ctx, row, form.projectKeyPrefix);
            if (confirmToken && address) {
                // At most one per address per form per day: the dedupe entity is
                // the form. The confirmation page is outside the app (the
                // requester is not a member), so it is the email's only link.
                await enqueueEmail(db, {
                    tenantId: ctx.tenantId,
                    type: 'PM_INTAKE_CONFIRM_ADDRESS',
                    toEmail: address,
                    entityId: form.id,
                    payload: {
                        module: 'PM',
                        fields: { formName: form.name, reference: intakeReference(row.id), confirmUrl: appLink(publicIntakeConfirmPath(confirmToken, form.locale)) },
                    },
                    sourceModules: ['PM'],
                    requestId: ctx.requestId,
                });
            }
            return { reference: intakeReference(row.id), updates };
        }),
    );
    return { ...created, confirmation: form.definition.confirmation };
}

/**
 * The workspace a confirmation link belongs to, or `null` for a link that no
 * longer works: an unknown, spent or old one, or one whose workspace is
 * deleted or does not hold PM in full now.
 */
async function confirmLinkWorkspace(rawToken: string, now: Date): Promise<{ tenantId: string; tenantSlug: string; tokenHash: string } | null> {
    if (typeof rawToken !== 'string' || !CONFIRM_TOKEN.test(rawToken)) return null;
    const tokenHash = sha256Hex(rawToken);
    const found = await runWithoutRls({ reason: 'pm-public-intake-resolve' }, (db) =>
        db.intakeRequest.findUnique({ where: { confirmTokenHash: tokenHash }, select: { tenantId: true, createdAt: true, tenant: { select: publicTenantSelect } } }),
    );
    if (!found || now.getTime() - found.createdAt.getTime() > CONFIRM_LINK_DAYS * 24 * 60 * 60 * 1000) return null;
    if (!(await workspaceTakesPublicIntake(found.tenant))) return null;
    return { tenantId: found.tenantId, tenantSlug: found.tenant.slug, tokenHash };
}

/** Whether an emailed confirmation link still works: what its page asks before it offers the button. It changes nothing. */
export async function intakeConfirmLinkOpens(rawToken: string, now: Date = new Date()): Promise<boolean> {
    return isPmPublicIntakeOpen() && (await confirmLinkWorkspace(rawToken, now)) !== null;
}

/**
 * A requester presses "Confirm my address" (the POST behind the emailed
 * link's page; a GET never confirms, because mail scanners follow links).
 * Confirms the address on the request's form, the link's request and the
 * address's other requests on that form included, and sends any decision
 * already made on them. Every refusal is the same 404.
 */
export async function confirmIntakeRequesterAddress(rawToken: string, now: Date = new Date()): Promise<{ confirmed: true }> {
    if (!isPmPublicIntakeOpen()) throw publicFormNotFound();
    const link = await confirmLinkWorkspace(rawToken, now);
    if (!link) throw invalidLink();

    const ctx = await buildTenantSystemJobContext({ tenantId: link.tenantId, tenantSlug: link.tenantSlug, job: 'pm-intake-confirm-address' });
    await runInPmContext(ctx, async (db) => {
        const r = await IntakeRepository.getByConfirmToken(db, ctx, link.tokenHash);
        if (!r || !r.formId || !r.requesterAddressHash) throw invalidLink();
        const ids = await IntakeRepository.confirmAddressOnForm(db, ctx, r.formId, r.requesterAddressHash, now);
        if (ids.length === 0) throw invalidLink();
        await logEvent(db, ctx, {
            action: 'INTAKE_REQUEST_REQUESTER_CONFIRMED',
            entityType: 'IntakeRequest',
            entityId: r.id,
            details: `The requester confirmed their address for ${ids.length} request(s) on form ${r.formId}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'IntakeRequest', operation: 'updated', summary: 'INTAKE_REQUEST_REQUESTER_CONFIRMED', changedFields: ['updatesConfirmedAt'] },
            metadata: { formId: r.formId, requestIds: ids },
        });
        // A decision made before the address was confirmed is sent now.
        const decided = await IntakeRepository.listDecidedForNotice(db, ctx, ids);
        const accepted = decided.filter((d) => d.status === 'ACCEPTED').map((d) => d.id);
        const merged = decided.filter((d) => d.status === 'MERGED').map((d) => d.id);
        if (accepted.length > 0) await enqueueRequesterNotices(db, ctx, accepted, { kind: 'ACCEPTED' });
        if (merged.length > 0) await enqueueRequesterNotices(db, ctx, merged, { kind: 'MERGED' });
        for (const d of decided) {
            if (d.status !== 'DECLINED' || !d.declineReason || d.declineReason === 'SPAM') continue;
            // guardrail-allow: n+1 — the declined requests among one address's requests on one form, each its own reason.
            await enqueueRequesterNotices(db, ctx, [d.id], { kind: 'DECLINED', reason: d.declineReason, explanation: d.declineExplanation });
        }
    });
    return { confirmed: true };
}

function invalidLink(): AppError {
    return notFound('This link is not valid or has expired.');
}
