'use client';

/**
 * The sheet a stock record opens in (Inflect Business P25.2c): its title, its
 * facts and what the caller puts under them, with one way to say that it is
 * being read or could not be.
 */
import type { ReactNode } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { Heading } from '@/components/ui/typography';
import { useErpT } from './use-erp-ui';

export function RecordSheet({ id, title, description, failed, ready, onClose, children }: {
    id: string;
    title: string;
    description?: string;
    failed: boolean;
    ready: boolean;
    onClose: () => void;
    children: ReactNode;
}) {
    const t = useErpT();
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={description} />
            <Sheet.Body>
                <div className="space-y-section" id={id}>
                    {failed && !ready ? (
                        <InlineNotice variant="error" id={`${id}-error`}>{t('erp.inventory.loadFailed')}</InlineNotice>
                    ) : !ready ? (
                        <p className="text-sm text-content-muted">{t('erp.inventory.loading')}</p>
                    ) : (
                        children
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

/** Label and value pairs; one under the other on a phone. An empty value reads as a dash. */
export function Facts({ id, rows }: { id?: string; rows: ReadonlyArray<readonly [label: string, value: ReactNode]> }) {
    return (
        <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]" id={id}>
            {rows.map(([label, value]) => (
                <div key={label} className="contents">
                    <dt className="text-content-muted">{label}</dt>
                    <dd className="min-w-0 break-words text-content-default">{value ?? '—'}</dd>
                </div>
            ))}
        </dl>
    );
}

/** A titled part of a sheet. */
export function SheetSection({ id, title, hint, actions, children }: {
    id: string;
    title: string;
    hint?: string;
    actions?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section aria-labelledby={`${id}-title`} className="space-y-default" id={id}>
            <div className="flex flex-wrap items-start justify-between gap-compact">
                <div className="min-w-0 space-y-tight">
                    <Heading level={3} id={`${id}-title`}>{title}</Heading>
                    {hint && <p className="text-sm text-content-muted">{hint}</p>}
                </div>
                {actions}
            </div>
            {children}
        </section>
    );
}
