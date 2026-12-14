/**
 * Pure helpers for finance's accounting links page (Inflect Business
 * P07.2b): the wire shapes the link routes answer, their API paths, the link
 * body as the route takes it, and the rule that keeps one command id for one
 * change. No React, so each is unit-tested alone.
 */
import type {
    CrmAccountingLinkResult,
    CrmAccountingLinkView,
    CrmAccountingProviderRecord,
    CrmAccountingProviderRecordPage,
} from '@/app-layer/usecases/crm/accounting-links';
import type { CrmAccountingConnectionView } from '@/app-layer/usecases/crm/accounting-connections';
import { isExternalCustomerId, isExternalItemId } from '@/lib/crm/accounting/contract';
import { newAccountingCommandId, type AccountingLinkKindValue, type Wire } from '@/lib/crm/accounting/screens';

export type BookConnectionWire = Wire<CrmAccountingConnectionView>;
export type LinkWire = Wire<CrmAccountingLinkView>;
export type BookRecordWire = Wire<CrmAccountingProviderRecord>;
export type BookPageWire = Wire<CrmAccountingProviderRecordPage>;
export type LinkResultWire = Wire<CrmAccountingLinkResult>;

export interface LinkPage {
    links: LinkWire[];
    nextCursor: string | null;
}

/** One page of links: the API's default. */
export const LINK_PAGE_SIZE = 50;

/** The base path of one connection's finance routes. */
function base(connectionId: string): string {
    return `/crm/finance/accounting/${encodeURIComponent(connectionId)}`;
}

/** The book's page of customers or items, with what each is linked to or looks like. */
export function bookPagePath(connectionId: string, kind: AccountingLinkKindValue, page: number): string {
    const params = new URLSearchParams({ kind, page: String(Math.max(1, Math.trunc(page))) });
    return `${base(connectionId)}/provider-records?${params.toString()}`;
}

/** The connection's effective links of one kind, newest first; or one record's. */
export function linkListPath(
    connectionId: string,
    kind: AccountingLinkKindValue,
    opts: { cursor?: string | null; localId?: string } = {},
): string {
    const params = new URLSearchParams({ kind, limit: String(opts.localId ? 1 : LINK_PAGE_SIZE) });
    if (opts.localId) params.set('localId', opts.localId);
    if (opts.cursor) params.set('cursor', opts.cursor);
    return `${base(connectionId)}/links?${params.toString()}`;
}

/** Where a link, a replacement or an unlink is sent. */
export function linkCommandPath(connectionId: string): string {
    return `${base(connectionId)}/links`;
}

/** The connections the page reads: those in use. */
export const BOOK_CONNECTIONS_PATH = '/crm/finance/accounting';

export interface LinkDraft {
    kind: AccountingLinkKindValue;
    localId: string | null;
    externalId: string;
    /** The record's effective link on screen, which the change replaces; null when it has none. */
    expectedLinkId: string | null;
}

/** The book's ids as the server takes them (the server's own checks): digits for a customer, a short code for an item. */
export function externalIdProblem(kind: AccountingLinkKindValue, externalId: string): 'required' | 'invalid' | null {
    const value = externalId.trim();
    if (!value) return 'required';
    return (kind === 'CUSTOMER' ? isExternalCustomerId(value) : isExternalItemId(value)) ? null : 'invalid';
}

/** The link body, or what is missing. */
export function linkBody(
    draft: LinkDraft,
    commandId: string,
):
    | { ok: true; body: { kind: AccountingLinkKindValue; localId: string; externalId: string; expectedLinkId: string | null; commandId: string } }
    | { ok: false; missing: 'record' | 'required' | 'invalid' } {
    if (!draft.localId) return { ok: false, missing: 'record' };
    const problem = externalIdProblem(draft.kind, draft.externalId);
    if (problem) return { ok: false, missing: problem };
    return {
        ok: true,
        body: { kind: draft.kind, localId: draft.localId, externalId: draft.externalId.trim(), expectedLinkId: draft.expectedLinkId, commandId },
    };
}

/** The unlink body: the link on screen, removed. */
export function unlinkBody(
    kind: AccountingLinkKindValue,
    link: { linkId: string; localId: string },
    commandId: string,
): { kind: AccountingLinkKindValue; localId: string; externalId: null; expectedLinkId: string; commandId: string } {
    return { kind, localId: link.localId, externalId: null, expectedLinkId: link.linkId, commandId };
}

/**
 * The command id for a change: the same id while the change is the same (a
 * lost answer sent again replays the first result), a new one as soon as the
 * record, the book's id or the link it replaces differs.
 */
export function commandFor(
    previous: { key: string; id: string } | null,
    draft: LinkDraft,
    mint: () => string = newAccountingCommandId,
): { key: string; id: string } {
    const key = JSON.stringify([draft.kind, draft.localId, draft.externalId.trim(), draft.expectedLinkId]);
    return previous && previous.key === key ? previous : { key, id: mint() };
}
