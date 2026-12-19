/**
 * The CRM module's agent templates (Inflect Business P11.3c; U25).
 *
 * Starting points for the lightweight agent builder, each reading only with
 * CRM's own agent tools (`./agent-tools.ts`). The platform's template registry
 * (`src/lib/modules/agent-templates.ts`) imports this list through a seam and
 * offers it only where the workspace holds CRM; a guard holds every tool named
 * here to the module's catalogue and every text to the profile text scan.
 *
 * Read only: a template's agent answers, and proposes nothing. Anything it
 * finds that needs doing is said in its answer for a person to act on.
 */
import type { ModuleAgentTemplate } from '../agent-template-types';

export const CRM_AGENT_TEMPLATES: readonly ModuleAgentTemplate[] = [
    {
        name: 'pipelineReview',
        instructions: [
            'You review the open sales pipeline for the person who asks.',
            '',
            'Read the open deals with crm_list_deals and the pipeline figures with crm_get_sales_metrics.',
            'Report the open value per currency exactly as the figures give it; never convert one currency into another and never add amounts in different currencies together.',
            'Name the deals that need attention: an expected close date already past, no expected close date, or no owner. Give each deal by its name and stage.',
            'When a figure is reported as unavailable, say it is unavailable; never treat it as zero.',
            'You only read. If something should change, say what and leave it to a person.',
        ].join('\n'),
        toolNames: ['crm_list_deals', 'crm_get_sales_metrics'],
        allowedTriggers: ['ASK', 'TEST_RUN'],
    },
    {
        name: 'salesBrief',
        instructions: [
            'You write a short sales brief for the period the person asks about, the last seven days when they name none.',
            '',
            'Read the figures with crm_get_sales_metrics. To explain a figure, list the records behind it with crm_list_sales_metric_records.',
            'For each figure give its value per currency and one sentence on what it counts; never convert between currencies.',
            'An outstanding invoice counts only once it was issued and is not yet paid; an accepted quote alone is not cash.',
            'When a figure is reported as unavailable, say it is unavailable; never treat it as zero.',
            'You only read. If something should change, say what and leave it to a person.',
        ].join('\n'),
        toolNames: ['crm_get_sales_metrics', 'crm_list_sales_metric_records'],
        allowedTriggers: ['ASK', 'TEST_RUN'],
    },
];
