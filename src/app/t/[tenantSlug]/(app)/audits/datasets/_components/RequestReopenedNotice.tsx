'use client';

/**
 * The request a file came from was reopened after the import (F3 order 1): what
 * happened and when, and what to do next. On the client data itself, and on each
 * piece of work that stands on it, where the data is named too. It stops nothing and
 * says nothing about the figures. Once the request is accepted again it is history
 * to check once, so it is no longer a warning.
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import { TextLink } from '@/components/ui/text-link';
import { reopenedSaid, type ReopenedUnder, type RequestReopened } from '@/lib/audit-datasets/request-reopened';

import { datasetHref, useDatasetWords } from './dataset-ui';

interface Props {
    tenantSlug: string;
    /** With the data named, on the page of a piece of work that stands on it. */
    reopened: RequestReopened | ReopenedUnder;
    /** Whether this person may still import a file into the audit: what to do next is said to nobody else. */
    mayImport: boolean;
}

export function RequestReopenedNotice({ tenantSlug, reopened, mayImport }: Props) {
    const { t, moment } = useDatasetWords();
    const dataset = 'dataset' in reopened ? reopened.dataset : null;
    return (
        <InlineNotice variant={reopened.state === 'ACCEPTED_AGAIN' ? 'info' : 'warning'} title={t('reopened.title')} id={dataset ? `request-reopened-${dataset.id}` : 'request-reopened'}>
            <div className="space-y-tight wrap-anywhere">
                <p>
                    {dataset && (
                        <>
                            <TextLink href={datasetHref(tenantSlug, dataset.id)}>{dataset.label}</TextLink>.{' '}
                        </>
                    )}
                    {reopenedSaid(reopened, t, moment)}
                </p>
                {mayImport && (
                    <p>
                        {t(`reopened.next.${reopened.state}`)}
                        {dataset && reopened.state !== 'CANCELLED' && ` ${t('reopened.next.work')}`}
                    </p>
                )}
                <p>
                    <TextLink href={`/t/${tenantSlug}/audits/requests/${encodeURIComponent(reopened.request.id)}`}>{t('detail.openRequest')}</TextLink>
                </p>
            </div>
        </InlineNotice>
    );
}

/** One for each piece of data the work stands on. */
export const RequestsReopened = ({ reopened, ...rest }: Omit<Props, 'reopened'> & { reopened: readonly ReopenedUnder[] }) => (
    <>
        {reopened.map((one) => (
            <RequestReopenedNotice key={one.dataset.id} reopened={one} {...rest} />
        ))}
    </>
);
