/**
 * Between a status report's marks and the Platform's decision log (Islestone module
 * 7.4d): which model wrote the text that a person saves, and what became of an answer
 * when the report was filed, written over or thrown away.
 *
 * The door (`usecases/module-answers.ts`) is loaded when it is needed. It brings the
 * guards, the skills and the call with it, and the report's pages, which read a report
 * on the server, need none of them.
 */
import type { DraftMark } from '@/app-layer/domain/pm/status/report-content';
import type { StatusReportTextsInput } from '@/app-layer/schemas/pm/status-report.schemas';
import type { RequestContext } from '@/app-layer/types';
import { badRequest } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import type { StatusReportSectionKey } from '@/lib/pm/status/report-types';

const door = () => import('@/app-layer/usecases/module-answers');

/**
 * What a save says of its texts, with the model's name from the log. An answer this
 * person was never given is refused: a report must not name a model that had no part
 * in it.
 */
export async function marksGiven(ctx: RequestContext, sections: StatusReportTextsInput['sections']): Promise<Map<StatusReportSectionKey, DraftMark | null>> {
    const answers = [...new Set(sections.flatMap((s) => s.drafted?.answerId ?? []))];
    const models = new Map<string, string>();
    if (answers.length > 0) {
        const [{ moduleAnswerModel }, { STATUS_REPORT_TEXT }] = await Promise.all([door(), import('@/lib/modules/pm/questions/status-report')]);
        // guardrail-allow: n+1 — one save holds the texts of one draft, or of two when some were drafted again.
        for (const answer of answers) {
            const model = await moduleAnswerModel(ctx, STATUS_REPORT_TEXT, answer);
            if (!model) throw badRequest('This text does not come from a draft that was made for you.', { reason: 'REPORT_TEXT_DRAFT_UNKNOWN' });
            models.set(answer, model);
        }
    }
    const marks = new Map<StatusReportSectionKey, DraftMark | null>();
    for (const { key, drafted } of sections) {
        if (drafted) marks.set(key, { by: models.get(drafted.answerId)!, answer: drafted.answerId, of: drafted.of, changed: drafted.changed, figures: drafted.figuresReadAt });
        else if (drafted === null) marks.set(key, null);
    }
    return marks;
}

/**
 * Say what the person did with each answer, after what they did has committed. The
 * report is theirs and is done by then, so a log that cannot be written is a warning
 * and never their refusal.
 */
export async function tellOutcomes(ctx: RequestContext, outcomes: Iterable<readonly [answer: string, outcome: 'ACCEPTED' | 'EDITED' | 'REJECTED']>): Promise<void> {
    const all = [...outcomes];
    if (all.length === 0) return;
    try {
        const { recordModuleAnswerOutcome } = await door();
        // guardrail-allow: n+1 — a report holds the texts of one answer, or of the few it was drafted with again.
        for (const [answer, outcome] of all) await recordModuleAnswerOutcome(ctx, answer, outcome);
    } catch (err) {
        logger.warn('pm.status-report.answer-outcome-not-recorded', { component: 'pm', tenantId: ctx.tenantId, answers: all.length, error: err instanceof Error ? err.name : 'unknown' });
    }
}
