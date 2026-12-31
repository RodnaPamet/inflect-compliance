/**
 * What an AI model would accept a request with (roadmap 7.2b): a suggestion that
 * fills the "Accept" dialog. A person's click asks for it, a person changes it
 * and accepts, and the accept is the one that was there before
 * (`acceptIntakeRequest`). Nothing is stored here and the model does nothing.
 *
 *   - **As the person who asks.** The choices are the ones the dialog gives
 *     them, and a request they do not see is a 404. Who may not accept is
 *     refused before the door is asked.
 *   - **The request is the most hostile text of the module**: anybody with the
 *     form's link wrote it. What reads like an order is refused by the door's
 *     guard, which is expected; the person reads the request and fills the
 *     dialog by hand. What passes can at most bring about a wrong choice from
 *     the workspace's own lists (`domain/pm/intake-suggestion.ts`).
 *   - **What is sent**: the title, the text and the form's answers without the
 *     sender's name and any email address; the names of the projects this
 *     person sees, of their teams, of the types and the labels. Never who sent
 *     it, its files or how many there were, later emails or the remark
 *     (`docs/sub-processors.md`, entry (i)).
 *   - **Nobody is suggested** as assignee or to wait on: people are named by
 *     people (ADR 0006).
 *   - **How it went** is on the answer's row of the AI decision log, which is
 *     where the door's answers wait for a decision.
 */
import { checkTriage } from '@/app-layer/domain/pm/intake';
import { readSuggestion, suggestionFacts, suggestionOutcome, type AcceptedWith, type Choices } from '@/app-layer/domain/pm/intake-suggestion';
import { assertCanAcceptIntake } from '@/app-layer/policies/pm/intake';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import { recordModuleAnswerOutcome, recordModuleAnswerUnseen } from '@/app-layer/usecases/module-answers';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { REQUEST_TRIAGE } from '@/lib/modules/pm/questions/request-triage';
import type { AnswerLanguage, ModuleFact } from '@/lib/modules/question-types';
import { logger } from '@/lib/observability/logger';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { IntakeSuggestion, SuggestionShown } from '@/lib/pm/intake/types';

import { askOfModel } from './ask-of-model';
import { readStoredAnswers } from './intake-request';

/** An open request this person sees: only such a one can be accepted. */
async function openRequest(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
    const request = await IntakeRepository.getRequest(db, ctx, v, id);
    if (!request) throw notFound('Request not found');
    const refusal = checkTriage('accept', request.status);
    if (refusal) throw new ConflictError(refusal.message, { reason: refusal.reason });
    return request;
}

/** What the "Accept" dialog lets this person choose from, now. */
async function choicesOf(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility): Promise<Choices> {
    // One after the other: a transaction has one connection.
    return {
        projects: await ProjectRepository.list(db, ctx, v),
        types: await WorkItemTypeRepository.list(db, ctx),
        labels: await LabelRepository.list(db, ctx),
        teams: await TeamRepository.list(db, ctx),
    };
}

/** The facts of the question, read as this person. The door calls it, once they may ask. */
export async function readSuggestionFacts(ctx: RequestContext, id: string): Promise<ModuleFact[]> {
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const r = await openRequest(db, ctx, v, id);
        // Read only to be taken out of the text: a member's own name, or the one an outsider gave.
        const requester = r.requesterUserId ? (await PmMemberRepository.contactsOf(db, ctx, [r.requesterUserId])).get(r.requesterUserId)?.name : r.requesterDisplayName;
        return suggestionFacts(
            { title: r.title, text: r.requestBody, formName: r.form?.name ?? null, answers: readStoredAnswers(r.answersJson), projectId: r.projectId },
            requester ?? null,
            await choicesOf(db, ctx, v),
        );
    });
}

/** Ask for a suggestion. It costs money, so a person's click starts it, and takes up to two minutes. */
export async function suggestAcceptance(ctx: RequestContext, id: string, { language }: { language: AnswerLanguage }): Promise<IntakeSuggestion> {
    await assertCanAcceptIntake(ctx, id);
    // Before the door, whose refusals are about the person and the workspace: a request they do not see is a 404 whatever the switches say.
    await runInPmReadContext(ctx, async (db) => openRequest(db, ctx, await visibleProjects(ctx, db), id));
    const answer = await askOfModel(ctx, REQUEST_TRIAGE, { requestId: id }, { language });
    // Read again, for what went, was decided or was hidden from this person while the model wrote.
    const suggestion = await runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const request = await openRequest(db, ctx, v, id);
        return readSuggestion(answer.claims, request, await choicesOf(db, ctx, v));
    }).catch(async (err: unknown) => {
        await recordOutcome(ctx, answer.answerId, 'UNSEEN');
        throw err;
    });
    // Nothing to fill the dialog with, so nobody will decide about it.
    if (!suggestion.project && !suggestion.type && !suggestion.priority && suggestion.labels.length === 0) await recordOutcome(ctx, answer.answerId, 'UNSEEN');
    return { ...suggestion, answerId: answer.answerId, model: answer.model };
}

/** The log's own failure never undoes, or hides, what the person did. */
async function recordOutcome(ctx: RequestContext, answerId: string, outcome: 'ACCEPTED' | 'EDITED' | 'REJECTED' | 'UNSEEN'): Promise<void> {
    await (outcome === 'UNSEEN' ? recordModuleAnswerUnseen(ctx, answerId) : recordModuleAnswerOutcome(ctx, answerId, outcome)).catch((err: unknown) => {
        logger.warn('the outcome of a suggestion was not recorded', { component: 'pm-intake', tenantId: ctx.tenantId, outcome, error: err instanceof Error ? err.name : 'unknown' });
    });
}

/** A request was accepted from a dialog that a suggestion had filled: say how much of it stood. */
export async function recordSuggestionAccepted(ctx: RequestContext, answerId: string, shown: SuggestionShown, accepted: AcceptedWith): Promise<void> {
    await recordOutcome(ctx, answerId, suggestionOutcome(shown, accepted));
}

/**
 * The person closed the dialog, or left the request, without accepting from the
 * suggestion. That is a word on it only if the dialog had shown it to them, and while the
 * request could still be accepted.
 */
export async function dismissSuggestion(ctx: RequestContext, id: string, { answerId, shown }: { answerId: string; shown: boolean }): Promise<void> {
    await assertCanAcceptIntake(ctx, id);
    const request = await runInPmReadContext(ctx, async (db) => IntakeRepository.getRequest(db, ctx, await visibleProjects(ctx, db), id));
    if (!request) throw notFound('Request not found');
    await recordOutcome(ctx, answerId, shown && !checkTriage('accept', request.status) ? 'REJECTED' : 'UNSEEN');
}
