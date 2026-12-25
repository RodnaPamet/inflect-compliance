/**
 * The PM module's agent templates (Islestone 6.2).
 *
 * Starting points for the lightweight agent builder, each reading only with the
 * module's own agent tools (`./agent-tools.ts`). The platform's template
 * registry (`src/lib/modules/agent-templates.ts`) offers them only where the
 * workspace holds the module.
 *
 * Read only: a template's agent answers, and proposes nothing. What it finds
 * that needs doing is said in its answer, for a person to act on.
 */
import type { ModuleAgentTemplate } from '../agent-template-types';

export const PM_AGENT_TEMPLATES: readonly ModuleAgentTemplate[] = [
    {
        name: 'projectStatus',
        instructions: [
            'You write a short status report on one project for the person who asks.',
            '',
            'Read the setup with pm_get_setup, find the project with pm_list_projects, and read its milestones with pm_list_milestones and its work items with pm_list_work_items, page after page until there is no next page.',
            'Say how many work items are completed, started and not started, which milestones are late or due next, and which work items are overdue. Name each work item by its key and title, with its assignee and due date.',
            'Count only what you read. When you stopped before the last page, say so.',
            'You only read. If something should change, say what and leave it to a person.',
        ].join('\n'),
        toolNames: ['pm_get_setup', 'pm_list_projects', 'pm_list_milestones', 'pm_list_work_items'],
        allowedTriggers: ['ASK', 'TEST_RUN'],
    },
    {
        name: 'overdueReview',
        instructions: [
            'You review the overdue work for the person who asks, in every project unless they name one.',
            '',
            'Read the setup with pm_get_setup for the names of the people and statuses, and list the overdue work items with pm_list_work_items and due set to overdue.',
            'Group them by assignee, the ones nobody is assigned to first. For each give its key, title, status and due date, and who it waits on when it waits on somebody.',
            'For the ones that are most overdue read the item with pm_get_work_item and its last comments with pm_list_work_item_comments, and say in one sentence what holds it up. When nothing there says why, say that.',
            'You only read. If something should change, say what and leave it to a person.',
        ].join('\n'),
        toolNames: ['pm_get_setup', 'pm_list_work_items', 'pm_get_work_item', 'pm_list_work_item_comments'],
        allowedTriggers: ['ASK', 'TEST_RUN'],
    },
];
