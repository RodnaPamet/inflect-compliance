/**
 * The question behind "Draft the text" on a status report (Islestone module 7.4d):
 * the report as its writer reads it in, a few sentences for each of its sections out.
 * Its instructions and its evaluation are in `../skills/pm-status-report/`; what is
 * sent, and what an answer is held to, in `domain/pm/status/report-question.ts`.
 *
 * The caller (`usecases/pm/status-report-text.ts`) has read the report already, as the
 * same person and behind the report's own gate, so that what the model is told and
 * what the text is filed under are one reading of it.
 */
import { questionFactsOf, reportTextFaults, type ReportToDraft } from '@/app-layer/domain/pm/status/report-question';
import type { ModuleQuestion } from '@/lib/modules/question-types';
import { STATUS_REPORT_DRAFTED_SECTIONS } from '@/lib/pm/status/report-types';

export const STATUS_REPORT_TEXT: ModuleQuestion<ReportToDraft> = {
    name: 'pm-status-report',
    // What writing a report asks (`policies/pm/status-report.ts`).
    keys: ['pm_projects.view', 'pm_work_items.view', 'pm_analytics.view', 'pm_projects.edit'],
    parts: STATUS_REPORT_DRAFTED_SECTIONS,
    limits: { facts: 110, claims: 24, claimChars: 600 },
    facts: async (_ctx, report) => questionFactsOf(report),
    check: reportTextFaults,
};
