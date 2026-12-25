/**
 * The PM module's agent tools (Islestone 6.2; owner decision 798; the module
 * map's "Islestone's remaining phases inside the module").
 *
 * A module declares its agent tools here, as data typed by the shared tool
 * types, and the one tool registry (`src/lib/mcp/tools/registry.ts`) offers
 * them only to a request whose workspace holds the module. Every tool must
 * name a permission key of this module in `authorize.keys`
 * (`tests/unit/module-permission-keys.test.ts`). Handlers call the module's
 * own usecases; nothing here may load a model SDK or any runtime code of the
 * engine.
 *
 * Each tool is a read the module's public API makes (`pm/v1`), through the same
 * usecase and so the same visibility: an agent sees what the person it acts for
 * sees, narrowed to its key's projects. The scopes are the API's own
 * (`contract/api-keys.ts`), and an agent's key may hold only the two that read
 * (`agentMayHoldModuleScope`). Text comes back as plain text (`agent-reads.ts`).
 *
 * The names are copied, by module, into the leaf catalogue
 * (`MCP_MODULE_READ_TOOL_NAMES`), which a guard holds equal to this list.
 * Every argument schema is strict: a member a tool does not take is refused,
 * never ignored.
 */
import { z } from 'zod';

import { DUE_FILTERS } from '@/app-layer/domain/pm/work-item-due';
import { getAgentWorkItem, getAgentWorkSetup, listAgentWorkItemComments } from '@/app-layer/usecases/pm/agent-reads';
import { listCycles } from '@/app-layer/usecases/pm/cycle';
import { listMilestones } from '@/app-layer/usecases/pm/milestone';
import { listProjects } from '@/app-layer/usecases/pm/project';
import { searchWorkspace } from '@/app-layer/usecases/pm/search';
import { listWorkItems } from '@/app-layer/usecases/pm/work-item';
import type { McpReadTool } from '@/lib/mcp/tools/types';
import { serializeCycle, serializeMilestone, serializeProject, serializeWorkItemSummary, toListQuery } from '@/lib/pm/api/v1/serialize';
import { MAX_PER_TYPE_LIMIT } from '@/lib/pm/search/types';
import { listCursorOf, toolPageInfo } from '@/lib/pm/tool-cursor';

const id = z.string().min(1).max(64);
/** One id or several, comma-joined, as the list's filters take them. */
const ids = z.string().min(1).max(2000);
const cursor = z.string().min(1).max(2000);

const CYCLE_STATUSES = ['upcoming', 'current', 'ended', 'completed'] as const;

/** The two scopes an agent's key may hold in the module. */
const CONFIGURATION = { resource: 'pm', action: 'read' } as const;
const WORK_ITEMS = { resource: 'pm_work_items', action: 'read' } as const;

const CURSOR_PROPERTY = { type: 'string', description: 'pageInfo.nextCursor of the previous page.' } as const;

const noArgs = z.object({}).strict();

export const pmGetSetupTool: McpReadTool<z.infer<typeof noArgs>> = {
    name: 'pm_get_setup',
    description:
        'What the ids in project management mean: each team with its statuses in order, the work item ' +
        "types, the labels and the members, with today's date. Work items name these by id only, so " +
        'read this once before reading or filtering them. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    argsSchema: noArgs,
    resourceScope: CONFIGURATION,
    authorize: {
        keys: ['pm_projects.view'],
        basis: 'effective',
        mirrors: 'GET /api/t/:slug/pm/v1/teams, /statuses, /work-item-types, /labels and /members',
    },
    run: async (ctx) => getAgentWorkSetup(ctx),
};

const projectsArgs = z.object({ teamId: id.optional(), includeArchived: z.boolean().optional() }).strict();

export const pmListProjectsTool: McpReadTool<z.infer<typeof projectsArgs>> = {
    name: 'pm_list_projects',
    description: 'The projects the caller may see, with their key prefix, team and due date. Read-only.',
    inputSchema: {
        type: 'object',
        properties: { teamId: { type: 'string' }, includeArchived: { type: 'boolean' } },
        additionalProperties: false,
    },
    argsSchema: projectsArgs,
    resourceScope: CONFIGURATION,
    authorize: { keys: ['pm_projects.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/pm/v1/projects' },
    run: async (ctx, args) => ({ items: (await listProjects(ctx, args)).map(serializeProject) }),
};

const milestonesArgs = z.object({ projectId: id }).strict();

export const pmListMilestonesTool: McpReadTool<z.infer<typeof milestonesArgs>> = {
    name: 'pm_list_milestones',
    description: "One project's milestones in their order, each with its due date and progress. Read-only.",
    inputSchema: {
        type: 'object',
        properties: { projectId: { type: 'string' } },
        required: ['projectId'],
        additionalProperties: false,
    },
    argsSchema: milestonesArgs,
    resourceScope: CONFIGURATION,
    authorize: { keys: ['pm_projects.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/pm/v1/projects/:projectId/milestones' },
    run: async (ctx, args) => ({ items: (await listMilestones(ctx, args.projectId)).map(serializeMilestone) }),
};

const cyclesArgs = z.object({ teamId: id.optional(), status: z.enum(CYCLE_STATUSES).optional() }).strict();

export const pmListCyclesTool: McpReadTool<z.infer<typeof cyclesArgs>> = {
    name: 'pm_list_cycles',
    description:
        'The cycles (a team\'s fixed work periods), newest first, with their dates and how many work items ' +
        'are in scope, started and completed. Read-only.',
    inputSchema: {
        type: 'object',
        properties: { teamId: { type: 'string' }, status: { type: 'string', enum: [...CYCLE_STATUSES] } },
        additionalProperties: false,
    },
    argsSchema: cyclesArgs,
    resourceScope: CONFIGURATION,
    authorize: { keys: ['pm_cycles.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/pm/v1/cycles' },
    run: async (ctx, args) => ({ items: (await listCycles(ctx, args)).map(serializeCycle) }),
};

const searchArgs = z
    .object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(MAX_PER_TYPE_LIMIT).optional() })
    .strict();

export const pmSearchTool: McpReadTool<z.infer<typeof searchArgs>> = {
    name: 'pm_search',
    description:
        'Search the projects and work items the caller may see: names, keys such as ENG-12, titles, ' +
        'descriptions and comments, the best matches first. Without access to work items only projects ' +
        'are searched. Read-only.',
    inputSchema: {
        type: 'object',
        properties: {
            query: { type: 'string', minLength: 1, maxLength: 200 },
            limit: { type: 'integer', minimum: 1, maximum: MAX_PER_TYPE_LIMIT, description: 'Matches of each kind.' },
        },
        required: ['query'],
        additionalProperties: false,
    },
    argsSchema: searchArgs,
    resourceScope: CONFIGURATION,
    authorize: { keys: ['pm_projects.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/pm/search' },
    run: async (ctx, args) => searchWorkspace(ctx, args.query, { perTypeLimit: args.limit }),
};

const workItemsArgs = z
    .object({
        projectId: ids.optional(),
        teamId: ids.optional(),
        typeId: ids.optional(),
        statusId: ids.optional(),
        statusCategory: z.string().min(1).max(200).optional(),
        priority: z.string().min(1).max(200).optional(),
        labelId: ids.optional(),
        parentId: ids.optional(),
        assigneeId: ids.optional(),
        createdById: ids.optional(),
        cycleId: ids.optional(),
        milestoneId: ids.optional(),
        waitingOnId: ids.optional(),
        due: z.enum(DUE_FILTERS).optional(),
        q: z.string().min(1).max(200).optional(),
        includeArchived: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: cursor.optional(),
    })
    .strict();

export const pmListWorkItemsTool: McpReadTool<z.infer<typeof workItemsArgs>> = {
    name: 'pm_list_work_items',
    description:
        'The work items the caller may see, a page at a time, filtered by project, team, type, status, ' +
        'priority, label, parent, assignee, creator, cycle, milestone, who it waits on, due date or words. ' +
        'Each filter takes one id or several joined with commas; pm_get_setup says what the ids mean. Read-only.',
    inputSchema: {
        type: 'object',
        properties: {
            projectId: { type: 'string' },
            teamId: { type: 'string' },
            typeId: { type: 'string' },
            statusId: { type: 'string' },
            statusCategory: { type: 'string', description: 'A status category of pm_get_setup, or several joined with commas.' },
            priority: { type: 'string', description: 'URGENT, HIGH, MEDIUM, LOW or NONE, or several joined with commas.' },
            labelId: { type: 'string' },
            parentId: { type: 'string', description: "An item's id: its sub-items." },
            assigneeId: { type: 'string' },
            createdById: { type: 'string' },
            cycleId: { type: 'string' },
            milestoneId: { type: 'string' },
            waitingOnId: { type: 'string' },
            due: { type: 'string', enum: [...DUE_FILTERS] },
            q: { type: 'string', description: 'Words in the title, the description or a comment, or a key.' },
            includeArchived: { type: 'boolean', description: 'Also the items of archived projects.' },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            cursor: CURSOR_PROPERTY,
        },
        additionalProperties: false,
    },
    argsSchema: workItemsArgs,
    resourceScope: WORK_ITEMS,
    authorize: { keys: ['pm_work_items.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/pm/v1/work-items' },
    run: async (ctx, { includeArchived, cursor: after, ...filters }) => {
        const page = await listWorkItems(ctx, toListQuery({ ...filters, ...(after && { cursor: listCursorOf(after) }), includeArchived: includeArchived ? 'true' : 'false' }));
        return { items: page.items.map(serializeWorkItemSummary), pageInfo: toolPageInfo(page.pageInfo) };
    },
};

const workItemArgs = z.object({ workItem: id }).strict();

const WORK_ITEM_PROPERTY = { type: 'string', description: 'Its key, such as ENG-12, or its id.' } as const;

export const pmGetWorkItemTool: McpReadTool<z.infer<typeof workItemArgs>> = {
    name: 'pm_get_work_item',
    description:
        'One work item: its fields, custom fields and description, its first sub-items, and what it blocks, ' +
        'is blocked by or relates to. An item the caller may not see is named as hidden and nothing more. Read-only.',
    inputSchema: {
        type: 'object',
        properties: { workItem: WORK_ITEM_PROPERTY },
        required: ['workItem'],
        additionalProperties: false,
    },
    argsSchema: workItemArgs,
    resourceScope: WORK_ITEMS,
    authorize: { keys: ['pm_work_items.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/pm/v1/work-items/:id and /relations' },
    run: async (ctx, args) => getAgentWorkItem(ctx, args.workItem),
};

const commentsArgs = z
    .object({ workItem: id, limit: z.number().int().min(1).max(100).optional(), cursor: cursor.optional() })
    .strict();

export const pmListWorkItemCommentsTool: McpReadTool<z.infer<typeof commentsArgs>> = {
    name: 'pm_list_work_item_comments',
    description: "One work item's comments as text, a page at a time. Read-only.",
    inputSchema: {
        type: 'object',
        properties: {
            workItem: WORK_ITEM_PROPERTY,
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            cursor: CURSOR_PROPERTY,
        },
        required: ['workItem'],
        additionalProperties: false,
    },
    argsSchema: commentsArgs,
    resourceScope: WORK_ITEMS,
    authorize: { keys: ['pm_work_items.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/pm/v1/work-items/:id/comments' },
    run: async (ctx, { workItem, cursor: after, limit }) => listAgentWorkItemComments(ctx, workItem, { limit, ...(after && { cursor: listCursorOf(after) }) }),
};

export const PM_AGENT_TOOLS: ReadonlyArray<McpReadTool<unknown>> = [
    pmGetSetupTool,
    pmListProjectsTool,
    pmListMilestonesTool,
    pmListCyclesTool,
    pmSearchTool,
    pmListWorkItemsTool,
    pmGetWorkItemTool,
    pmListWorkItemCommentsTool,
] as ReadonlyArray<McpReadTool<unknown>>;
