/**
 * The CRM inbox's toolbar filter (Inflect Business P08.2b): which mailbox the
 * list shows, among the ones that name the reader. Every mailbox by default.
 * Open, mine, unassigned, review, closed and all are the page's segmented
 * view rather than a filter, because the list always shows exactly one of
 * them.
 *
 * The filter is read by the server (`connectionId` on the list API), so the
 * list holds exactly the conversations the filter names.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { Inbox } from 'lucide-react';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const CRM_INBOX_FILTER_KEYS = ['mailbox'] as const;

function inboxFilterDefsInput(t: T, tGroup: TGroup, mailboxes: ReadonlyArray<{ id: string; label: string }>) {
    return {
        mailbox: {
            label: t('crm.inbox.filters.mailbox'),
            description: t('crm.inbox.filters.mailboxDesc'),
            group: tGroup('attributes'),
            icon: Inbox,
            options: mailboxes.map((m) => ({ value: m.id, label: m.label })),
            multiple: false,
        },
    } as const;
}

/** The toolbar's filter, with the reader's mailboxes as its options. */
export function buildCrmInboxFilters(t: T, tGroup: TGroup, mailboxes: ReadonlyArray<{ id: string; label: string }>) {
    return createTypedFilterDefs()(inboxFilterDefsInput(t, tGroup, mailboxes)).filters;
}
