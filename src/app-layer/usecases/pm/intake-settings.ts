/**
 * A PM project's intake settings (Islestone module A8; Islestone's
 * `usecases/intake-settings.ts`, sub-phase 2.6a, same licensor; its owner
 * decisions 93 and 95): whether it takes requests, and its notify list. The
 * module's settings read and write them under `pm_intake.manage`. Turning
 * intake on for the first time with no notify list puts the person who turned
 * it on on the list (decision 95). The list is rung for each new request
 * (A12b, `bells.ts`).
 *
 * The project's email address (A9c; Islestone's 2.6c): turning email on mints
 * the address the first time (`<token>@<PM_INTAKE_EMAIL_DOMAIN>`), only while
 * inbound email is open on the deployment; generating a new address retires
 * the old one for good (audited `INTAKE_ADDRESS_ROTATED`, never with the
 * address).
 *
 * A project may also name one recipient list, the workspace's or its own
 * (A12g; Islestone's 2.7e, decision 142), rung beside the notify list.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageIntake } from '@/app-layer/policies/pm/intake';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { IntakeEmailRepository } from '@/app-layer/repositories/pm/IntakeEmailRepository';
import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { RecipientListRepository } from '@/app-layer/repositories/pm/RecipientListRepository';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { intakeAddress, mintAddressToken } from '@/lib/pm/intake/email/address';
import { isPmInboundEmailOpen, pmIntakeEmailDomain } from '@/lib/pm/intake/email/switch';
import type { ProjectIntakeSettings } from '@/lib/pm/intake/types';

import { refuseForSeat } from './person-refusal';

/** Every visible, live project with its intake (off when it has none), its notify list and its new requests. */
export async function listProjectIntakeSettings(ctx: RequestContext): Promise<ProjectIntakeSettings[]> {
    await assertCanManageIntake(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const projects = await ProjectRepository.list(db, ctx, v);
        const ids = projects.map((p) => p.id);
        const [intakes, notify, pending, emails] = await Promise.all([
            IntakeRepository.listProjectIntakes(db, ctx, ids),
            IntakeRepository.listNotifyMembers(db, ctx, ids),
            IntakeRepository.countPendingByProject(db, ctx, v, ids),
            IntakeEmailRepository.listProjectEmails(db, ctx, ids),
        ]);
        const emailBy = new Map(emails.map((e) => [e.projectId, e]));
        const intakeBy = new Map(intakes.map((i) => [i.projectId, i]));
        const pendingBy = new Map(pending.map((p) => [p.projectId, p.count]));
        return projects.map((p) => ({
            projectId: p.id,
            projectName: p.name,
            keyPrefix: p.keyPrefix,
            isPrivate: p.isPrivate,
            enabled: intakeBy.get(p.id)?.enabled ?? false,
            notifyUserIds: notify.filter((n) => n.projectId === p.id).map((n) => n.userId),
            recipientListId: intakeBy.get(p.id)?.recipientListId ?? null,
            pendingCount: pendingBy.get(p.id) ?? 0,
            ...emailView(emailBy.get(p.id)),
        }));
    });
}

function emailView(e: { emailEnabled: boolean; emailToken: string | null } | null | undefined): { emailEnabled: boolean; emailAddress: string | null } {
    return { emailEnabled: e?.emailEnabled ?? false, emailAddress: e?.emailToken ? intakeAddress(e.emailToken, pmIntakeEmailDomain()) : null };
}

export interface SetProjectIntakeInput {
    enabled: boolean;
    /** The whole notify list; absent leaves it as it is (or seeds it, see above). */
    notifyUserIds?: string[];
    /** The recipient list rung beside it (A12g); null takes it off, absent leaves it. */
    recipientListId?: string | null;
    /** Whether the project's email address takes mail (A9c); absent leaves it. */
    emailEnabled?: boolean;
}

export async function setProjectIntake(ctx: RequestContext, projectId: string, input: SetProjectIntakeInput): Promise<ProjectIntakeSettings> {
    await assertCanManageIntake(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
        if (!project) throw notFound('Project not found');
        if (project.archivedAt && input.enabled) throw badRequest(`${project.name} is archived and takes no requests.`);
        const before = await IntakeRepository.getProjectIntake(db, ctx, project.id);
        const current = (await IntakeRepository.listNotifyMembers(db, ctx, [project.id])).map((n) => n.userId);

        let notify = input.notifyUserIds ? [...new Set(input.notifyUserIds)] : current;
        // The people's memberships are read FOR KEY SHARE before the rows that
        // name them are written, so a removal in flight is waited for and seen
        // (a 400, as naming any non-member), never met by the foreign key. Somebody
        // on the list already stays, also who may not be chosen any more: each save
        // sends the whole list, and one refused for them would hold up every other (8.1d).
        if (input.notifyUserIds) {
            const staying = await PmMemberRepository.lockMembers(db, ctx, notify.filter((id) => current.includes(id)));
            const added = notify.filter((id) => !staying.has(id));
            const active = await PmMemberRepository.lockActiveUserIds(db, ctx, project.id, added);
            const missing = added.filter((id) => !active.has(id));
            if (missing.length > 0) await refuseForSeat(db, ctx, missing);
            if (missing.length > 0) throw badRequest('Only active members who can see this project can be on its notify list.');
        } else if (!before && input.enabled && current.length === 0) {
            notify = (await PmMemberRepository.lockActiveUserIds(db, ctx, project.id, [ctx.userId])).has(ctx.userId) ? [ctx.userId] : [];
        }

        const listBefore = before?.recipientListId ?? null;
        const listAfter = input.recipientListId === undefined ? listBefore : input.recipientListId;
        if (listAfter !== null && listAfter !== listBefore) {
            const list = await RecipientListRepository.getById(db, ctx, listAfter);
            if (!list || list.archivedAt || (list.projectId !== null && list.projectId !== project.id)) {
                throw badRequest('Choose a live recipient list of the workspace or of this project.');
            }
        }

        const after = await IntakeRepository.upsertProjectIntake(db, ctx, project.id, input.enabled);
        if (notify !== current) await IntakeRepository.replaceNotifyMembers(db, ctx, project.id, notify);
        if (listAfter !== listBefore) await IntakeRepository.setRecipientList(db, ctx, project.id, listAfter);
        const mailboxBefore = await IntakeEmailRepository.getProjectEmail(db, ctx, project.id);
        let mailbox: { emailEnabled: boolean; emailToken: string | null } | null = mailboxBefore;
        if (input.emailEnabled !== undefined && input.emailEnabled !== (mailboxBefore?.emailEnabled ?? false)) {
            if (input.emailEnabled && !isPmInboundEmailOpen()) {
                throw new ConflictError('Inbound email is switched off on this deployment.', { reason: 'INBOUND_EMAIL_CLOSED' });
            }
            const minted = input.emailEnabled && !mailboxBefore?.emailToken ? { emailToken: mintAddressToken(), emailTokenRotatedAt: new Date() } : {};
            mailbox = await IntakeEmailRepository.setProjectEmail(db, ctx, project.id, { emailEnabled: input.emailEnabled, ...minted });
        }

        const changed: string[] = [];
        if ((before?.enabled ?? false) !== after.enabled) changed.push('enabled');
        if ([...notify].sort().join() !== [...current].sort().join()) changed.push('notifyList');
        if (listAfter !== listBefore) changed.push('recipientListId');
        if ((mailboxBefore?.emailEnabled ?? false) !== (mailbox?.emailEnabled ?? false)) changed.push('emailEnabled');
        if (changed.length > 0) {
            await logEvent(db, ctx, {
                action: 'PROJECT_INTAKE_UPDATED',
                entityType: 'Project',
                entityId: project.id,
                details: `Changed the intake of project ${project.keyPrefix}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'ProjectIntake', operation: before ? 'updated' : 'created', changedFields: changed, summary: 'PROJECT_INTAKE_UPDATED' },
                metadata: { projectId: project.id, enabled: after.enabled, notifyCount: notify.length, recipientListId: listAfter, emailEnabled: mailbox?.emailEnabled ?? false },
            });
        }
        const [pending] = await IntakeRepository.countPendingByProject(db, ctx, v, [project.id]);
        return {
            projectId: project.id,
            projectName: project.name,
            keyPrefix: project.keyPrefix,
            isPrivate: project.isPrivate,
            enabled: after.enabled,
            notifyUserIds: notify,
            recipientListId: listAfter,
            pendingCount: pending?.count ?? 0,
            ...emailView(mailbox),
        };
    });
}

/**
 * Generate a new email address for a project (A9c): the old one stops working
 * at once, and every reply address built on it with it. Turning email on
 * first mints one, so this is for an address that leaked or is abused.
 */
export async function rotateProjectIntakeAddress(ctx: RequestContext, projectId: string): Promise<ProjectIntakeSettings> {
    await assertCanManageIntake(ctx, projectId);
    const rotatedId = await runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const p = await ProjectRepository.getVisible(db, ctx, v, projectId);
        if (!p) throw notFound('Project not found');
        const intake = await IntakeEmailRepository.getProjectEmail(db, ctx, p.id);
        if (!intake?.emailToken) throw new ConflictError('The project has no email address yet: turn its email on first.', { reason: 'NO_ADDRESS' });
        await IntakeEmailRepository.setProjectEmail(db, ctx, p.id, { emailToken: mintAddressToken(), emailTokenRotatedAt: new Date() });
        await logEvent(db, ctx, {
            action: 'INTAKE_ADDRESS_ROTATED',
            entityType: 'Project',
            entityId: p.id,
            details: `Generated a new intake email address for project ${p.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'ProjectIntake', operation: 'updated', changedFields: ['emailToken'], summary: 'INTAKE_ADDRESS_ROTATED' },
            metadata: { projectId: p.id },
        });
        return p.id;
    });
    const after = (await listProjectIntakeSettings(ctx)).find((s) => s.projectId === rotatedId);
    if (!after) throw notFound('Project not found');
    return after;
}
