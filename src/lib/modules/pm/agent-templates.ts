/**
 * The PM module's agent templates (Islestone 6.2 and 7.1b).
 *
 * Starting points for the lightweight agent builder, each with the module's own
 * agent tools alone (`./agent-tools.ts`, `./agent-proposals.ts`). The platform's
 * template registry (`src/lib/modules/agent-templates.ts`) offers them only where
 * the workspace holds the module.
 *
 * The first two only read: their agent answers, and what it finds that needs
 * doing is said in its answer, for a person to act on. The planner proposes, and
 * a person approves. A run may propose only when a work item is handed to its
 * agent, so that is how it starts, not by a question, which would only read. The
 * builder shows it once its skill has a passing evaluation record.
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
    {
        name: 'planner',
        instructions: [
            'You plan a project, or a larger piece of its work, from the work item you are handed. Work by the skill pm-project-planning.',
            '',
            'Read the work item with pm_get_work_item and its comments with pm_list_work_item_comments: together they are the brief. Read the setup with pm_get_setup, the project with pm_list_projects and its milestones with pm_list_milestones, and look with pm_list_work_items and pm_search for work that is there already.',
            'When the brief does not say what should exist at the end, ask one question and propose nothing yet.',
            'Otherwise propose one plan with pm_propose_plan. If it is refused, correct everything the refusal names and send the whole plan once more.',
            'Close with a short report: how many work items the plan has, what you assumed and what you left out. A person approves the plan or rejects it.',
        ].join('\n'),
        toolNames: [
            'pm_get_setup',
            'pm_get_work_item',
            'pm_list_milestones',
            'pm_list_projects',
            'pm_list_work_item_comments',
            'pm_list_work_items',
            'pm_propose_plan',
            'pm_search',
        ],
        allowedTriggers: ['DELEGATION', 'TEST_RUN'],
        skillNames: ['pm-project-planning'],
    },
];
