'use client';

/**
 * The documentation pack as a PDF, in the side panel's Tables view (Islestone module
 * A34j; Islestone's file of the same name, sub-phase 4.6g, same licensor; its owner
 * decisions 408 and 417): made on the server when a person asks ("Make PDF", offered
 * only as the server says), shown while it is drawn and checked for malware, then
 * previewed and downloaded as any file of the canvas is. One made before the drawing
 * or an underlay last changed says so.
 *
 * Nothing shows where there is no PDF to read or ask for: the deployment keeps files
 * closed, or the reader may not ask and none was made.
 */
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { AttachmentList } from '@/components/pm/work-items/attachments/AttachmentList';
import { PageFilePaths } from '@/components/pm/work-items/data/file-paths';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { Heading } from '@inflect/ui/components/ui/typography';

import { useElectricalPdf } from './use-electrical-pdf';

/** The module made it, so nobody is offered its removal. */
const neverRemoved = () => undefined;

export function ElectricalPackPanel({ pageId }: { pageId: string }) {
    const t = useTranslations('modules.pm.electrical.pack.panel');
    const headingId = useId();
    const { data, phase, request, reread } = useElectricalPdf(pageId);
    const [asking, setAsking] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    if (!data || (data.pdf === null && !data.viewer.request)) return null;

    const ask = async () => {
        setAsking(true);
        setFailure(null);
        try {
            await request();
        } catch (err) {
            setFailure(err instanceof ApiClientError && err.reason ? err.reason : t('failed'));
        } finally {
            setAsking(false);
        }
    };
    return (
        <section aria-labelledby={headingId} className="space-y-tight" data-testid="electrical-pack-pdf">
            <Heading level={3} id={headingId}>
                {t('heading')}
            </Heading>
            <p className="text-xs text-content-muted">{t('hint')}</p>
            {data.pdf && (
                <PageFilePaths pageId={pageId}>
                    <AttachmentList attachments={[data.pdf]} onRemove={neverRemoved} onChanged={() => void reread()} label={t('label')} />
                </PageFilePaths>
            )}
            <div role="status" className="space-y-tight text-xs text-content-muted">
                {phase === 'preparing' && <p>{t('preparing')}</p>}
                {phase === 'idle' && data.pdf === null && <p>{data.withheld ? t('withheld') : t('absent')}</p>}
                {phase !== 'preparing' && data.stale && <p>{t('stale')}</p>}
            </div>
            {phase === 'notMade' && (
                <p role="alert" className="text-xs text-content-error">
                    {t('notMade')}
                </p>
            )}
            {failure && (
                <p role="alert" className="text-xs text-content-error">
                    {failure}
                </p>
            )}
            {data.viewer.request && <Button variant="secondary" size="sm" text={data.pdf ? t('makeAgain') : t('make')} disabled={asking || phase === 'preparing'} onClick={() => void ask()} />}
        </section>
    );
}
