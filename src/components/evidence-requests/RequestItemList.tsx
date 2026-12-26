'use client';

/**
 * WHAT THE COMPANY PROVIDED ON AN EVIDENCE REQUEST (Infleqt Audit 3b, #6237):
 * the uploads and web links a person at the audited company added through the
 * Client namespace. One list for both sides: the Client's request page (with
 * Remove on the items it may remove) and the auditor's (owner decision 66,
 * "Provided by the client", with download).
 *
 * A link opens in a new tab with no opener and no referrer; its text is the
 * item's title and its address is shown beside it, as text, so what it points
 * at is never hidden behind a label. Nothing is rendered as HTML.
 *
 * A file the virus check has not cleared (Infleqt Audit 3H, decision 79) is
 * named, not linked, with a label saying why: in strict mode it cannot be
 * opened yet, and a link to a refusal tells nobody anything. So is a
 * colleague's upload the firm kept to its uploader (Infleqt Audit 4Ul,
 * decision 149): `canDownload` is the server's answer. Its description still
 * shows (Infleqt Audit 4Um, decision 155): only the download is held back.
 *
 * A file deleted under the period the firm keeps client files for (owner
 * decision 24) keeps its name here, never a link: the firm sees when it went,
 * the client only that it did.
 *
 * An item's description (4Um) is what its adder said it is, shown as text
 * under its name, on both sides; its adder may change it while
 * `canEditDescription` says so.
 */
import { useTranslations } from 'next-intl';
import { ExternalLink, Paperclip } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';

/** The server's reading of a file's virus check (`fileSafetyOf`). */
export type FileSafetyState = 'AVAILABLE' | 'WAITING_FOR_CHECK' | 'FLAGGED';

export interface RequestItem {
    id: string;
    kind: 'FILE' | 'LINK';
    title: string;
    /** What its adder says it is (4Um). */
    description?: string | null;
    url: string | null;
    fileName: string | null;
    sizeBytes: number | null;
    /** FILE only: absent or AVAILABLE means it can be opened. */
    safety?: FileSafetyState | null;
    addedBy: { id: string; name: string | null };
    createdAt: string;
    /** An acceptance put it into the evidence register. */
    accepted: boolean;
    /** The server's own answer: the viewer may remove it now. */
    canRemove?: boolean;
    /** The server's own answer: the viewer may change its description now (4Um). */
    canEditDescription?: boolean;
    /** FILE only, the server's own answer: false names the file without a link (4Ul). Absent reads as true. */
    canDownload?: boolean;
    /** FILE only, the firm's side: when the file was deleted under its retention period. */
    fileDeletedAt?: string | null;
    /** FILE only, the client's side: the file was deleted; no date is given. */
    fileDeleted?: boolean;
}

/** An http(s) address, or null: the server validates a link, and a page links nothing else. */
export function safeHttpHref(url: string | null): string | null {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
    } catch {
        return null;
    }
}

function sizeLabel(bytes: number | null): string | null {
    if (bytes === null) return null;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function RequestItemList({
    items,
    downloadHref,
    onRemove,
    onEditDescription,
    idPrefix,
}: {
    items: readonly RequestItem[];
    /** The download URL of a FILE item. */
    downloadHref: (item: RequestItem) => string;
    /** Offered on items whose `canRemove` is true. */
    onRemove?: (item: RequestItem) => void;
    /** Offered on items whose `canEditDescription` is true (4Um). */
    onEditDescription?: (item: RequestItem) => void;
    idPrefix: string;
}) {
    const t = useTranslations('requestItems');
    if (items.length === 0) {
        return (
            <p className="text-sm text-content-muted" id={`${idPrefix}-empty`}>
                {t('empty')}
            </p>
        );
    }
    return (
        <ul className="divide-y divide-border-subtle rounded-md border border-border-subtle" id={`${idPrefix}-list`}>
            {items.map((item) => {
                const deleted = item.kind === 'FILE' && (item.fileDeleted === true || !!item.fileDeletedAt);
                return (
                <li
                    key={item.id}
                    className="flex flex-wrap items-start justify-between gap-default px-4 py-3"
                    data-testid="request-item"
                    id={`${idPrefix}-item-${item.id}`}
                >
                    {/* A phone gives the name the whole row and puts the buttons under it. */}
                    <div className="min-w-0 flex-1 space-y-tight max-md:basis-full">
                        <div className="flex flex-wrap items-center gap-tight">
                            {/* One flex item, so a name of several lines keeps its icon beside it. */}
                            <span className="flex min-w-0 items-start gap-tight">
                                {item.kind === 'FILE' ? (
                                    <Paperclip className="mt-1 size-4 shrink-0 text-content-muted" aria-hidden="true" />
                                ) : (
                                    <ExternalLink className="mt-1 size-4 shrink-0 text-content-muted" aria-hidden="true" />
                                )}
                                {deleted ? (
                                    <span className="font-medium text-content-default wrap-anywhere" data-testid="request-item-deleted">
                                        {item.title}
                                    </span>
                                ) : item.kind === 'FILE' && item.safety && item.safety !== 'AVAILABLE' ? (
                                    <span className="font-medium text-content-default wrap-anywhere" data-testid="request-item-unopenable">
                                        {item.title}
                                    </span>
                                ) : item.kind === 'FILE' && item.canDownload === false ? (
                                    <span className="font-medium text-content-default wrap-anywhere" data-testid="request-item-name-only">
                                        {item.title}
                                    </span>
                                ) : item.kind === 'FILE' ? (
                                    <TextLink
                                        external
                                        href={downloadHref(item)}
                                        className="min-w-0 wrap-anywhere"
                                        data-testid="request-item-download"
                                    >
                                        {item.title}
                                    </TextLink>
                                ) : safeHttpHref(item.url) ? (
                                    <TextLink
                                        external
                                        href={safeHttpHref(item.url)!}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="min-w-0 wrap-anywhere"
                                        data-testid="request-item-link"
                                    >
                                        {item.title}
                                    </TextLink>
                                ) : (
                                    <span className="font-medium text-content-default wrap-anywhere">{item.title}</span>
                                )}
                            </span>
                            {item.accepted && (
                                <StatusBadge variant="success" size="sm">
                                    {t('accepted')}
                                </StatusBadge>
                            )}
                            {item.kind === 'FILE' && item.safety === 'WAITING_FOR_CHECK' && (
                                <StatusBadge variant="warning" size="sm" data-testid="request-item-waiting-check">
                                    {t('waitingForCheck')}
                                </StatusBadge>
                            )}
                            {deleted && (
                                <StatusBadge variant="neutral" size="sm">
                                    {t('deleted')}
                                </StatusBadge>
                            )}
                            {item.kind === 'FILE' && !deleted && item.canDownload === false && (
                                <StatusBadge variant="neutral" size="sm" data-testid="request-item-download-restricted">
                                    {t('downloadRestricted')}
                                </StatusBadge>
                            )}
                            {item.kind === 'FILE' && item.safety === 'FLAGGED' && (
                                <StatusBadge variant="error" size="sm" data-testid="request-item-flagged">
                                    {t('flagged')}
                                </StatusBadge>
                            )}
                        </div>
                        {item.description && (
                            <p
                                className="whitespace-pre-wrap text-sm text-content-default wrap-anywhere"
                                data-testid="request-item-description"
                                id={`${idPrefix}-description-${item.id}`}
                            >
                                {item.description}
                            </p>
                        )}
                        {deleted && (
                            <p className="text-xs text-content-muted">
                                {item.fileDeletedAt ? t('deletedOn', { date: formatDate(item.fileDeletedAt) }) : t('deletedForClient')}
                            </p>
                        )}
                        {item.kind === 'FILE' && item.safety === 'WAITING_FOR_CHECK' && (
                            <p className="text-xs text-content-muted">{t('waitingForCheckHint')}</p>
                        )}
                        <p className="text-xs text-content-muted wrap-anywhere">
                            {item.kind === 'FILE'
                                ? [item.fileName, sizeLabel(item.sizeBytes)].filter(Boolean).join(' · ')
                                : item.url}
                        </p>
                        <p className="text-xs text-content-subtle">
                            {t('addedBy', { name: item.addedBy.name ?? t('someone'), at: formatDateTime(item.createdAt) })}
                        </p>
                    </div>
                    {((onEditDescription && item.canEditDescription) || (onRemove && item.canRemove)) && (
                        <div className="flex flex-wrap gap-tight">
                            {onEditDescription && item.canEditDescription && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => onEditDescription(item)}
                                    id={`${idPrefix}-describe-${item.id}`}
                                >
                                    {item.description ? t('editDescription') : t('addDescription')}
                                </Button>
                            )}
                            {onRemove && item.canRemove && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => onRemove(item)}
                                    id={`${idPrefix}-remove-${item.id}`}
                                >
                                    {t('remove')}
                                </Button>
                            )}
                        </div>
                    )}
                </li>
                );
            })}
        </ul>
    );
}
