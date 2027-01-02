'use client';

/** Records the number the statistics gave the report (Inflect Business P35.1): of an approved worksheet, or of a report filed without one. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { statementSha } from '@/lib/erp/statements/statements-ui';
import { activityReportPath, isIncomingNumber, yearEndRoot, type ActivityHeadWire } from '@/lib/erp/year-end/year-end-ui';
import { DayField, isPaper, NO_PAPER, PaperFields } from '../financial-statements/fields';
import { sofiaDayOf } from '../financial-statements/[setId]/set-ui';
import { StatementFormModal } from '../financial-statements/StatementFormModal';
import { useYearEndSend } from './use-year-end-send';
import type { DialogProps } from './YearEndDialogs';

export function ActivityNumberModal({ bookId, year, data, today, row, onClose, onDone, onStale, onReread }: DialogProps & { row: ActivityHeadWire | null }) {
    const t = useTranslations('modules.erp.yearEnd');
    const [commandId] = useState(() => newErpCommandId('activity-number'));
    const [number, setNumber] = useState('');
    const [filedOn, setFiledOn] = useState('');
    const [paper, setPaper] = useState(NO_PAPER);
    const { saving, error, send } = useYearEndSend({ onStale, onReread });
    const filed = data.activityReport.items.find((i) => i.reportStatus === 'FILED') ?? null;
    const corrects = row ? row.correctsReportId : (filed?.id ?? null);
    const wrong = number.trim() !== '' && !isIncomingNumber(number);

    const save = async () => {
        const filing = { incomingNumber: number.trim(), filedOn, proof: { evidenceReference: paper.ref.trim(), sha256: statementSha(paper.sha) } };
        const answer = row
            ? await send(`${activityReportPath(bookId, row.id)}/filed`, { expectedVersion: row.version, ...filing })
            : await send(`${yearEndRoot(bookId)}/activity-reports/numbers`, { commandId, fiscalYear: Number(year), ...(corrects ? { corrects } : {}), ...filing });
        if (answer) onDone(t('activity.numberSaved'));
    };
    return (
        <StatementFormModal
            id="erp-year-end-number-form"
            title={t('activity.numberTitle', { year })}
            description={t(row ? 'activity.numberDesc' : 'activity.numberOutsideDesc')}
            confirmLabel={t('activity.numberConfirm')}
            disabled={!isIncomingNumber(number) || filedOn === '' || !isPaper(paper)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            {corrects && <InlineNotice variant="info">{t('activity.numberCorrects', { number: filed?.incomingNumber ?? '' })}</InlineNotice>}
            <FormField label={t('activity.number')} description={t('activity.numberHint')} error={wrong ? t('badNumber') : undefined} required>
                <Input id="erp-year-end-number" value={number} maxLength={60} onChange={(e) => setNumber(e.target.value)} />
            </FormField>
            <DayField id="erp-year-end-filed-on" label={t('activity.filedOn')} value={filedOn} onChange={setFiledOn} from={row ? sofiaDayOf(row.createdAt) : `${Number(year) + 1}-01-01`} to={today} />
            <PaperFields id="erp-year-end-number-paper" title={t('activity.receipt')} value={paper} onChange={setPaper} />
        </StatementFormModal>
    );
}
