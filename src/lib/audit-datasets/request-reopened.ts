/**
 * A REQUEST REOPENED AFTER ITS FILE WAS IMPORTED (F3 order 1 of docs/reasoning/ROADMAP.md).
 *
 * Only a file on an ACCEPTED request is imported, and the import asks it again with the
 * request's row held as it is completed. So a decision about the request made after the
 * import can only follow a reopening. That is read from the stamps the request's row keeps:
 *
 *   - NOT ACCEPTED NOW: somebody has asked the client about it again and the answer is not
 *     settled. `decidedAt` is the last time it was sent back. A return after the reopening
 *     writes over the reopening's own time, so that one is never claimed.
 *   - ACCEPTED AGAIN, and the client added something in between: what was imported may have
 *     been replaced. A client cannot take an accepted file off a request, so a replacement
 *     looks the same as an addition, and only a person can tell.
 *   - ACCEPTED AGAIN with nothing added: nothing is said. The file is still on the request
 *     and an auditor has read the answer again. The same bytes sent again add nothing.
 *
 * Nothing here says that the data is wrong. Pure.
 */
import { evidenceRequestLabel } from '@/lib/audit-evidence-requests/rules';

export type ReopenedState = 'SENT_BACK' | 'CANCELLED' | 'ACCEPTED_AGAIN';

export interface RequestReopened {
    request: { id: string; number: number; title: string };
    state: ReopenedState;
    /** Last sent back, cancelled, or accepted again. ISO time. */
    on: string;
    /** Once accepted again: the files and links the client added since the import, the imported file itself left out. */
    added: number;
}

/** The same, for work that stands on several datasets. */
export interface ReopenedUnder extends RequestReopened {
    dataset: { id: string; label: string };
}

export interface ImportedFrom {
    createdAt: Date;
    sourceFileSha256: string;
    request: { id: string; number: number; title: string; status: string; decidedAt: Date | null; cancelledAt: Date | null };
}

/** Something the client put on a request. The hash is null for a link, and for a file that was since deleted. */
export interface SentItem {
    createdAt: Date;
    sha256: string | null;
}

/** Whether somebody decided about the request after the import: all that is asked of most of them. */
export const decidedSince = ({ createdAt, request }: ImportedFrom): boolean => request.decidedAt !== null && request.decidedAt > createdAt;

export function requestReopened(imported: ImportedFrom, sent: readonly SentItem[]): RequestReopened | null {
    if (!decidedSince(imported)) return null;
    const { id, number, title, status, decidedAt, cancelledAt } = imported.request;
    const said = (state: ReopenedState, on: Date, added = 0): RequestReopened => ({ request: { id, number, title }, state, on: on.toISOString(), added });
    if (status === 'CANCELLED') return said('CANCELLED', cancelledAt ?? decidedAt!);
    if (status !== 'ACCEPTED') return said('SENT_BACK', decidedAt!);
    const added = sent.filter((item) => item.createdAt > imported.createdAt && item.sha256 !== imported.sourceFileSha256).length;
    return added === 0 ? null : said('ACCEPTED_AGAIN', decidedAt!, added);
}

/** Of `auditDatasets`: next-intl's `t`, or the server's translator. */
type Words = (key: string, values?: Record<string, string | number>) => string;

/** What happened, in one or two sentences: the same on a page and in an Excel file. */
export const reopenedSaid = ({ request, state, on, added }: RequestReopened, t: Words, moment: (at: string) => string): string =>
    t(`reopened.${state}`, { request: evidenceRequestLabel(request.number), title: request.title, date: moment(on), count: added });
