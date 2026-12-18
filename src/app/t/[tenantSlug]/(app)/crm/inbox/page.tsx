import { getTenantCtx } from '@/app-layer/context';
import { listCrmInboxMailboxes, listCrmMailThreads } from '@/app-layer/usecases/crm/mail-threads';
import { isCrmMailReviewer } from '@/app-layer/usecases/crm/policy';
import { INBOX_PAGE_SIZE, inboxConnectionOf, inboxListPath, inboxViewOf, mailThreadRowOf } from './inbox-ui';
import { InboxClient } from './InboxClient';

export const dynamic = 'force-dynamic';

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * CRM's inbox (Inflect Business P08.2b): the conversations read from the
 * team mailboxes the reader is on, to take, link to a customer, reply to and
 * close. Private conversations (an ambiguous sender, or a private record's
 * address) are a reviewer's view of their own.
 *
 * The first page is read here, through the usecase the API uses, for the
 * view and the mailbox in the URL; the list then asks the API for the same
 * pages under the same filters.
 */
export default async function CrmInboxPage({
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

    const reviewer = isCrmMailReviewer(ctx);
    const query = { view: inboxViewOf(first(sp.view), reviewer), connectionId: inboxConnectionOf(first(sp.mailbox)) };
    const [page, mailboxes] = await Promise.all([
        listCrmMailThreads(ctx, { view: query.view, ...(query.connectionId ? { connectionId: query.connectionId } : {}), limit: INBOX_PAGE_SIZE }),
        listCrmInboxMailboxes(ctx),
    ]);
    const thread = first(sp.thread);

    return (
        <InboxClient
            initial={{ items: page.items.map(mailThreadRowOf), nextCursor: page.nextCursor }}
            initialPath={inboxListPath(query)}
            initialLocation={{ view: query.view, thread: thread && RECORD_ID.test(thread) ? thread : null }}
            initialFilters={query.connectionId ? { mailbox: query.connectionId } : {}}
            mailboxes={mailboxes}
            reviewer={reviewer}
        />
    );
}
