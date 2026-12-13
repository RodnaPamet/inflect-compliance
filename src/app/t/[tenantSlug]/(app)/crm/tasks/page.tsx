import { getTenantCtx } from '@/app-layer/context';
import { listCrmTasks } from '@/app-layer/usecases/crm/tasks';
import { holdsCrmKey } from '@/app-layer/usecases/crm/policy';
import { TASK_PAGE_SIZE, taskApiQuery, taskListPath, taskListQuery, taskRowOf } from './task-ui';
import { TasksClient } from './TasksClient';

export const dynamic = 'force-dynamic';

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * CRM's follow-ups (Inflect Business P05.2): My day, what is overdue, every
 * open task and what is done, for the person, the whole team or nobody yet,
 * as a list or as a To do / In progress / Done board of the same tasks.
 *
 * The first page is read here, through the usecase the API uses, for the
 * filters in the URL; the list and the board then ask the API for the same
 * pages under the same filters.
 */
export default async function CrmTasksPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

    const query = taskListQuery({ when: first(sp.when), who: first(sp.who) });
    const page = await listCrmTasks(ctx, { ...taskApiQuery(query), limit: TASK_PAGE_SIZE });
    const task = first(sp.task);

    return (
        <TasksClient
            initial={{ items: page.items.map(taskRowOf), nextCursor: page.nextCursor }}
            initialPath={taskListPath(query)}
            initialLocation={{
                when: query.when,
                view: first(sp.view) === 'board' ? 'board' : 'list',
                task: task && RECORD_ID.test(task) ? task : null,
            }}
            initialFilters={query.who === 'me' ? {} : { who: query.who }}
            mayCreate={holdsCrmKey(ctx, 'accounts_manage')}
            mayAssign={holdsCrmKey(ctx, 'team_manage')}
        />
    );
}
