'use client';

/**
 * Whether the month's filing is in doubt (Inflect Business P24). While it is,
 * no amount to pay of the month moves; what was already released is unchanged,
 * and the panel says both. Somebody who made none of the month's declarations
 * closes it.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import type { DeclarationDisputeView, listDeclarationDisputes } from '@/app-layer/usecases/erp/hr/declarations/disputes';
import { DISPUTE_CLOSE_CODES, DISPUTE_OPEN_CODES } from '@/lib/erp/declarations/contract';
import { DECLARATIONS_PATH, disputesPath, type MonthKey } from '@/lib/erp/declarations/declarations-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../../tax/fields';
import { Facts } from '../../Facts';
import { HrDialog } from '../../HrDialog';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';

type DisputesAnswer = Awaited<ReturnType<typeof listDeclarationDisputes>>;
const NOTE_MIN = 3;
const NOTE_MAX = 2000;

export function DisputePanel({ of, declared, onChanged }: { of: MonthKey; declared: boolean; onChanged: () => void }) {
    const { t } = useDeclarationWords();
    const { data, error, mutate } = useTenantSWR<DisputesAnswer>(disputesPath(of), { keepPreviousData: false });
    const [act, setAct] = useState<'open' | 'close' | null>(null);
    const open = data?.items.find((d) => d.open) ?? null;
    const past = data?.items.filter((d) => !d.open) ?? [];
    const by = (name: string | null, at: string) => t('erp.payroll.run.byAt', { name: name ?? t('erp.payroll.common.unknownPerson'), at: formatDateTime(at) });
    const dialog = {
        onReread: () => void mutate(),
        onClose: () => setAct(null),
        onDone: () => {
            setAct(null);
            void mutate();
            onChanged();
        },
    };
    return (
        <section className="space-y-default" aria-label={t('erp.declarations.dispute.title')} id="erp-month-dispute">
            <Heading level={2}>{t('erp.declarations.dispute.title')}</Heading>
            {error && !data && <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>}
            {open && (
                <Card className="space-y-default" data-testid="open-dispute">
                    <InlineNotice variant="warning" id="erp-month-dispute-stopped" title={t('erp.declarations.dispute.stoppedTitle')}>
                        {t('erp.declarations.dispute.stopped')}
                    </InlineNotice>
                    <Facts
                        items={[
                            { label: t('erp.payroll.discard.codeLabel'), value: t(`erp.declarations.dispute.openCode.${open.openCode}`) },
                            { label: t('erp.declarations.dispute.opened'), value: by(open.openedBy, open.openedAt) },
                        ]}
                    />
                    {open.can.close ? (
                        <Button variant="secondary" size="sm" onClick={() => setAct('close')} id="erp-month-dispute-close">
                            {t('erp.declarations.dispute.close.open')}
                        </Button>
                    ) : (
                        <p className="text-sm text-content-muted">{t('erp.declarations.dispute.close.somebodyElse')}</p>
                    )}
                </Card>
            )}
            {data && !open && (
                <div className="space-y-compact">
                    <p className="text-sm text-content-muted">{t('erp.declarations.dispute.none')}</p>
                    {data.can.open && declared && (
                        <Button variant="secondary" size="sm" onClick={() => setAct('open')} id="erp-month-dispute-open">
                            {t('erp.declarations.dispute.open.open')}
                        </Button>
                    )}
                </div>
            )}
            {past.length > 0 && (
                <ul className="space-y-compact" id="erp-month-disputes-closed">
                    {past.map((d) => (
                        <li key={d.id}>
                            <Card className="space-y-compact">
                                <Facts
                                    items={[
                                        { label: t('erp.payroll.discard.codeLabel'), value: t(`erp.declarations.dispute.openCode.${d.openCode}`) },
                                        { label: t('erp.declarations.dispute.opened'), value: by(d.openedBy, d.openedAt) },
                                        ...(d.closeCode ? [{ label: t('erp.declarations.dispute.result'), value: t(`erp.declarations.dispute.closeCode.${d.closeCode}`) }] : []),
                                        ...(d.closedAt ? [{ label: t('erp.declarations.dispute.closed'), value: by(d.closedBy, d.closedAt) }] : []),
                                    ]}
                                />
                                {d.note && <p className="whitespace-pre-wrap break-words text-sm text-content-default">{d.note}</p>}
                            </Card>
                        </li>
                    ))}
                </ul>
            )}
            {act === 'open' && <OpenDisputeModal of={of} blocked={!data?.can.open || open !== null} {...dialog} />}
            {act === 'close' && open && <CloseDisputeModal dispute={open} {...dialog} />}
        </section>
    );
}

interface DisputeDialog {
    onDone: () => void;
    onReread: () => void;
    onClose: () => void;
}

function OpenDisputeModal({ of, blocked, ...dialog }: DisputeDialog & { of: MonthKey; blocked: boolean }) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const [openCode, setOpenCode] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="erp-dispute-open"
            title={t('erp.declarations.dispute.open.title')}
            description={t('erp.declarations.dispute.open.desc')}
            submitLabel={t('erp.declarations.dispute.open.submit')}
            blocked={blocked}
            version={null}
            // A month holds one open dispute, so the same sent twice stays one.
            send={() => (openCode ? send(`${DECLARATIONS_PATH}/disputes`, { bookId: of.bookId, declarationKind: of.kind, periodLabel: of.month, openCode }) : t('erp.filings.need.reason'))}
        >
            <ChoiceField
                id="erp-dispute-open-code"
                label={t('erp.payroll.discard.codeLabel')}
                options={DISPUTE_OPEN_CODES.map((c) => ({ value: c, label: t(`erp.declarations.dispute.openCode.${c}`) }))}
                value={openCode}
                onChange={setOpenCode}
            />
        </HrDialog>
    );
}

function CloseDisputeModal({ dispute, ...dialog }: DisputeDialog & { dispute: DeclarationDisputeView }) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const [closeCode, setCloseCode] = useState('');
    const [note, setNote] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="erp-dispute-close"
            title={t('erp.declarations.dispute.close.title')}
            description={t('erp.declarations.dispute.close.desc')}
            submitLabel={t('erp.declarations.dispute.close.submit')}
            blocked={!dispute.can.close}
            version={dispute.version}
            send={(expectedVersion) => {
                if (!closeCode) return t('erp.filings.need.reason');
                if (note.trim().length < NOTE_MIN) return t('erp.declarations.dispute.close.noteMissing');
                return send(`${DECLARATIONS_PATH}/disputes/${dispute.id}/close`, { expectedVersion, closeCode, note: note.trim() });
            }}
        >
            <ChoiceField
                id="erp-dispute-close-code"
                label={t('erp.declarations.dispute.result')}
                options={DISPUTE_CLOSE_CODES.map((c) => ({ value: c, label: t(`erp.declarations.dispute.closeCode.${c}`) }))}
                value={closeCode}
                onChange={setCloseCode}
            />
            <FormField label={t('erp.declarations.dispute.close.note')} description={t('erp.declarations.dispute.close.noteHint')} required>
                <Textarea id="erp-dispute-close-note" rows={4} value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}
