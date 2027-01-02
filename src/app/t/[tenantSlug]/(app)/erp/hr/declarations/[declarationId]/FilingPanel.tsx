'use client';

/**
 * How the filing of an approved declaration stands (Inflect Business P24): each
 * form's submission, what to do next, and the earlier ones. A person signs and
 * files in the agency's portal and records here what came back; nothing is sent
 * from Inflect. Handing off is one act for every form that waits, so the forms
 * of one declaration never part.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import type { DeclarationDetail } from '@/app-layer/usecases/erp/hr/declarations/views';
import { attemptsByForm, declarationFilePath, readyToHandOff } from '@/lib/erp/declarations/declarations-ui';
import { OfficialFiles } from '../../OfficialFiles';
import { useDeclarationWords } from '../use-declarations';
import { AttemptCard } from './AttemptCard';
import { HandoffModal } from './HandoffModal';
import { PrepareFilingModal } from './PrepareFilingModal';

export function FilingPanel({ d, onChanged }: { d: DeclarationDetail; onChanged: () => void }) {
    const { t } = useDeclarationWords();
    const [act, setAct] = useState<'prepare' | 'handoff' | null>(null);
    const [done, setDone] = useState<string | null>(null);
    const forms = attemptsByForm(d.attempts);
    const ready = readyToHandOff(d.attempts);
    const saved = (message: string) => {
        setAct(null);
        setDone(message);
        onChanged();
    };
    if (d.status !== 'APPROVED') {
        return <EmptyState size="sm" title={t('erp.declarations.filing.notApproved')} description={t(d.status === 'DISCARDED' ? 'erp.declarations.filing.putAside' : 'erp.declarations.filing.notApprovedDesc')} />;
    }
    return (
        <div className="space-y-default" id="erp-declaration-filing">
            {!d.dispatchActive && d.outcome === null && (
                <InlineNotice variant="info" id="erp-declaration-filing-off" title={t('erp.declarations.filing.offTitle')}>
                    {t('erp.declarations.filing.off')}
                </InlineNotice>
            )}
            <p className="text-sm text-content-muted">{t(`erp.declarations.filing.how.${d.declarationKind}`)}</p>
            <OfficialFiles
                files={d.files}
                program="NAP"
                choices={(['D1', 'D6'] as const)
                    .filter((form) => d.can.writeFiles && (form === 'D1' ? d.recordCount : d.columnCount) > 0)
                    .map((form) => ({ key: form, label: t(`erp.official.write.${form}`), path: declarationFilePath(d.id), body: { form } }))}
                onWritten={onChanged}
                settled={d.outcome !== null}
            />
            {done && (
                <InlineNotice variant="success" id="erp-declaration-filing-done" onDismiss={() => setDone(null)}>
                    {done}
                </InlineNotice>
            )}
            {(d.can.prepareAttempt || d.can.handOff) && (
                <div className="flex flex-wrap gap-compact">
                    {d.can.prepareAttempt && (
                        <Button variant="secondary" size="sm" onClick={() => setAct('prepare')} id="erp-declaration-filing-prepare">
                            {t('erp.declarations.filing.prepare.open')}
                        </Button>
                    )}
                    {d.can.handOff && ready.length > 0 && (
                        <Button variant="secondary" size="sm" onClick={() => setAct('handoff')} id="erp-declaration-filing-handoff">
                            {t('erp.filings.attempt.step.handOff')}
                        </Button>
                    )}
                </div>
            )}
            {forms.length === 0 && <EmptyState size="sm" title={t('erp.filings.attempt.none')} description={t('erp.declarations.filing.noneDesc')} />}
            {forms.map(({ service, attempts }) => (
                <section key={service} className="space-y-compact" aria-label={t(`erp.declarations.filing.form.${service}`)}>
                    <Heading level={2}>{t(`erp.declarations.filing.form.${service}`)}</Heading>
                    {attempts.map((a, i) => (
                        <AttemptCard key={a.id} attempt={a} records={service === 'NAP_D1' ? d.records : []} mayAct={i === 0 && d.can.record} onSaved={saved} onReread={onChanged} />
                    ))}
                </section>
            ))}
            {act === 'prepare' && <PrepareFilingModal d={d} onClose={() => setAct(null)} onReread={onChanged} onDone={() => saved(t('erp.filings.attempt.done.prepare'))} />}
            {act === 'handoff' && <HandoffModal attempts={ready} blocked={!d.can.handOff} onClose={() => setAct(null)} onReread={onChanged} onDone={() => saved(t('erp.filings.attempt.done.handOff'))} />}
        </div>
    );
}
