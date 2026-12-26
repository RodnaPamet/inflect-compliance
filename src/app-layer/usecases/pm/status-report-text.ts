/**
 * "Draft the text" on a status report (Islestone module 7.4d; the first question
 * through the door of 7.9): a model writes a few sentences for each section from the
 * report's own figures, and the person who asked reads them, changes them and files the
 * report as before.
 *
 * - **Nothing is stored here.** The answer goes back to the page. What the person saves
 *   of it is saved by `saveStatusReportTexts`, with a mark that a model wrote it.
 * - **The figures are the report's**, read once as this person and behind the report's own
 *   gate, never the project's of this minute: the text stands over those figures and
 *   is filed with them. So figures of an earlier day are read again first, as before a
 *   filing.
 * - **Everything else is the door's** (`usecases/module-answers.ts`): who may ask, the
 *   switches, the numbers, the guards, the call, the check. A refusal of it reaches the
 *   page as it is; the page has a sentence for each
 *   (`src/components/pm/questions/refusal.ts`).
 *
 * Whoever may write the report may ask, in a private project too.
 */
import { namesBehind, partsToDraft, questionFactsOf, textsFrom } from '@/app-layer/domain/pm/status/report-question';
import { assertCanWriteStatusReports } from '@/app-layer/policies/pm/status-report';
import type { RequestContext } from '@/app-layer/types';
import { askModuleQuestion, moduleAnswerModel, moduleQuestionRefusal, recordModuleAnswerOutcome } from '@/app-layer/usecases/module-answers';
import { AppError, ConflictError, forbidden } from '@/lib/errors/types';
import { STATUS_REPORT_TEXT } from '@/lib/modules/pm/questions/status-report';
import type { AnswerLanguage } from '@/lib/modules/question-types';
import type { StatusReportData, StatusReportTextDraft, StatusReportTextOffer } from '@/lib/pm/status/report-types';

import { getStatusReport, getStatusReportDraft } from './status-report';

/** Refusals that pass by themselves: the button stays, and says so when it is pressed. */
const FOR_NOW: ReadonlySet<string> = new Set(['AI_STOPPED', 'AI_DAILY_LIMIT_REACHED', 'AI_TOO_MANY_REQUESTS']);

/** Whether this person is offered a draft of this report's text. Reads settings and counters, and calls no model. */
export async function getStatusReportTextOffer(ctx: RequestContext, id: string): Promise<StatusReportTextOffer> {
    await assertCanWriteStatusReports(ctx, id);
    const report = await getStatusReport(ctx, id);
    if (report.state !== 'DRAFT' || report.projectArchived || partsToDraft(report).length === 0) return { offer: null };
    const refusal = await moduleQuestionRefusal(ctx, STATUS_REPORT_TEXT);
    if (refusal === null || FOR_NOW.has(refusal)) return { offer: 'OPEN' };
    // The workspace's own switch, which only its owner turns.
    if (refusal === 'AI_TURNED_OFF_FOR_WORKSPACE' && ctx.appPermissions?.admin.tenant_lifecycle) return { offer: 'SWITCHED_OFF' };
    return { offer: null };
}

/** The door's refusal, with the items a person can go and look at instead of the ids of facts. */
function inTheirWords(err: unknown, report: StatusReportData): unknown {
    const details = err instanceof AppError ? (err.details as { reason?: string; facts?: string[] } | undefined) : undefined;
    if (details?.reason !== 'AI_FACT_READS_AS_ORDER') return err;
    return forbidden('One of the texts this draft would rest on reads like an instruction to the AI, so nothing was asked.', {
        reason: 'AI_FACT_READS_AS_ORDER',
        items: namesBehind(questionFactsOf(report), details.facts ?? []),
    });
}

/** Ask for the text of a draft. It costs money each time, so only a person's click comes here. */
export async function draftStatusReportText(ctx: RequestContext, id: string, expectedVersion: number | undefined, language: AnswerLanguage, now: Date = new Date()): Promise<StatusReportTextDraft> {
    const report = await getStatusReportDraft(ctx, id, expectedVersion, now);
    if (report.figuresOutOfDate) throw new ConflictError('The figures were read on an earlier day. Update them before you ask for a text about them.', { reason: 'REPORT_FIGURES_OLD' });
    const { claims, model, answerId } = await askModuleQuestion(ctx, STATUS_REPORT_TEXT, report, { language }).catch((err: unknown) => {
        throw inTheirWords(err, report);
    });
    const texts = textsFrom(claims, partsToDraft(report));
    if (texts.length === 0) {
        // Nobody is shown it, so nobody would ever decide it.
        await recordModuleAnswerOutcome(ctx, answerId, 'REJECTED');
        throw new ConflictError('The AI found nothing to say from these records.', { reason: 'AI_NOTHING_TO_SAY' });
    }
    return { answerId, model, figuresReadAt: report.factsReadAt, texts };
}

/** The person took a draft back before saving any of it: the log is told, and there is nothing else to undo. */
export async function takeBackStatusReportText(ctx: RequestContext, id: string, answerId: string): Promise<void> {
    await assertCanWriteStatusReports(ctx, id);
    if (await moduleAnswerModel(ctx, STATUS_REPORT_TEXT, answerId)) await recordModuleAnswerOutcome(ctx, answerId, 'REJECTED');
}
