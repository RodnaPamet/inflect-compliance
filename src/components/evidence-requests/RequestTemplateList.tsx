'use client';

/**
 * TEMPLATE FILES ON AN EVIDENCE REQUEST (Infleqt Audit 4Uf, #6449): the blank
 * workbooks and forms the firm attached for the client to download and fill.
 * One list for both sides: the firm's request page (who attached it, and
 * Remove for whoever may edit the request) and the Client's (the file only).
 *
 * A file the virus check has not cleared is named, not linked, with a label
 * saying why, as the client's own uploads are (Infleqt Audit 3H).
 */
import { useTranslations } from 'next-intl';
import { FileDown } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';

import type { FileSafetyState } from './RequestItemList';

export interface RequestTemplate {
    id: string;
    fileName: string;
    sizeBytes: number | null;
    safety: FileSafetyState | null;
    /** The firm's side only: who attached it. */
    addedBy?: { id: string; name: string | null };
    createdAt?: string;
    /** The firm's side only: when the file was deleted under its retention period. */
    fileDeletedAt?: string | null;
}

/** A size in the largest unit that reads naturally. */
export function templateSizeLabel(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function RequestTemplateList({
    templates,
    downloadHref,
    onRemove,
    idPrefix,
}: {
    templates: readonly RequestTemplate[];
    downloadHref: (template: RequestTemplate) => string;
    /** Offered on every template when given: the page passes it only to someone who may edit the request. */
    onRemove?: (template: RequestTemplate) => void;
    idPrefix: string;
}) {
    const t = useTranslations('requestTemplates');
    const tItems = useTranslations('requestItems');
    if (templates.length === 0) {
        return (
            <p className="text-sm text-content-muted" id={`${idPrefix}-empty`}>
                {t('empty')}
            </p>
        );
    }
    return (
        <ul className="divide-y divide-border-subtle rounded-md border border-border-subtle" id={`${idPrefix}-list`}>
            {templates.map((template) => (
                <li
                    key={template.id}
                    className="flex flex-wrap items-start justify-between gap-default px-4 py-3"
                    data-testid="request-template"
                    id={`${idPrefix}-template-${template.id}`}
                >
                    {/* A phone gives the name the whole row and puts Remove under it. */}
                    <div className="min-w-0 flex-1 space-y-tight max-md:basis-full">
                        <div className="flex flex-wrap items-center gap-tight">
                            {/* One flex item, so a name of several lines keeps its icon beside it. */}
                            <span className="flex min-w-0 items-start gap-tight">
                                <FileDown className="mt-1 size-4 shrink-0 text-content-muted" aria-hidden="true" />
                                {template.safety === 'AVAILABLE' ? (
                                    <TextLink
                                        external
                                        href={downloadHref(template)}
                                        className="min-w-0 wrap-anywhere"
                                        data-testid="request-template-download"
                                    >
                                        {template.fileName}
                                    </TextLink>
                                ) : (
                                    <span className="font-medium text-content-default wrap-anywhere" data-testid="request-template-unopenable">
                                        {template.fileName}
                                    </span>
                                )}
                            </span>
                            {template.fileDeletedAt && (
                                <StatusBadge variant="neutral" size="sm">
                                    {tItems('deleted')}
                                </StatusBadge>
                            )}
                            {template.safety === 'WAITING_FOR_CHECK' && (
                                <StatusBadge variant="warning" size="sm">
                                    {tItems('waitingForCheck')}
                                </StatusBadge>
                            )}
                            {template.safety === 'FLAGGED' && (
                                <StatusBadge variant="error" size="sm">
                                    {tItems('flagged')}
                                </StatusBadge>
                            )}
                        </div>
                        {template.safety === 'WAITING_FOR_CHECK' && (
                            <p className="text-xs text-content-muted">{tItems('waitingForCheckHint')}</p>
                        )}
                        {template.fileDeletedAt && (
                            <p className="text-xs text-content-muted">
                                {tItems('deletedOn', { date: formatDate(template.fileDeletedAt) })}
                            </p>
                        )}
                        {template.sizeBytes !== null && (
                            <p className="text-xs text-content-muted">{templateSizeLabel(template.sizeBytes)}</p>
                        )}
                        {template.addedBy && template.createdAt && (
                            <p className="text-xs text-content-subtle">
                                {t('addedBy', {
                                    name: template.addedBy.name ?? tItems('someone'),
                                    at: formatDateTime(template.createdAt),
                                })}
                            </p>
                        )}
                    </div>
                    {onRemove && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => onRemove(template)}
                            id={`${idPrefix}-remove-${template.id}`}
                        >
                            {t('remove')}
                        </Button>
                    )}
                </li>
            ))}
        </ul>
    );
}
