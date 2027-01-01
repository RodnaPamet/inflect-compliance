'use client';

/** Start a set of records (Inflect Business P27.1): which system it comes from, when it was taken out, and the day ERP opens on. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { toYMD } from '@/components/ui/date-picker/date-utils';
import { MIGRATION_CURRENCIES } from '@/lib/erp/cutover/migration';
import { migrationPacksPath } from '@/lib/erp/cutover/migration-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { ActModal } from '../_shared/ActModal';
import { SelectField } from '../_shared/SelectField';
import { useErpT } from '../_shared/use-erp-ui';
import { DayField } from '../close/fields';
import { useMigrationSend } from './use-migration-send';

/** The start of a chosen day where the person is, so it is never later than now. */
function startOfDay(ymd: string): string {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d).toISOString();
}

export function CreatePackModal({ bookId, onClose, onDone }: { bookId: string; onClose: () => void; onDone: (packId: string) => void }) {
    const t = useErpT();
    const act = useMigrationSend(() => undefined);
    const [form, setForm] = useState({ source: '', exported: '', day: '', currency: 'BGN' });
    // The same command while the same set is sent again; another one once anything changed.
    const [commandId, setCommandId] = useState(() => newErpCommandId('migration'));
    const change = (next: Partial<typeof form>) => {
        setForm((f) => ({ ...f, ...next }));
        setCommandId(newErpCommandId('migration'));
    };
    const future = form.exported !== '' && form.exported > (toYMD(new Date()) ?? '');

    async function start() {
        const done = await act.send<{ id: string }>(migrationPacksPath(bookId), {
            commandId, sourceLabel: form.source.trim(), sourceExportedAt: startOfDay(form.exported), cutoverDay: form.day, sourceCurrency: form.currency,
        });
        if (done.ok) onDone(done.body.id);
    }
    return (
        <ActModal
            id="erp-migration-create" title={t('erp.migration.create.title')} description={t('erp.migration.create.description')} confirm={t('erp.migration.create.confirm')}
            act={act} onConfirm={() => void start()} onClose={onClose} disabled={!form.source.trim() || !form.exported || !form.day || future}
        >
            <FormField label={t('erp.migration.create.source')} hint={t('erp.migration.create.sourceHint')} required>
                <Input id="erp-migration-create-source" value={form.source} maxLength={120} onChange={(e) => change({ source: e.target.value })} />
            </FormField>
            <DayField id="erp-migration-create-exported" label={t('erp.migration.create.exported')} description={t('erp.migration.create.exportedHint')} value={form.exported} onChange={(exported) => change({ exported })} />
            {future && <p className="text-sm text-content-error" role="alert">{t('erp.migration.create.futureDay')}</p>}
            <DayField id="erp-migration-create-day" label={t('erp.migration.create.day')} description={t('erp.migration.create.dayHint')} value={form.day} onChange={(day) => change({ day })} />
            <SelectField
                id="erp-migration-create-currency" label={t('erp.migration.create.currency')} hint={t('erp.migration.create.currencyHint')} required value={form.currency}
                options={MIGRATION_CURRENCIES.map((c) => ({ value: c, label: t(`erp.migration.create.currencyName.${c}`) }))}
                onChange={(currency) => currency && change({ currency })}
            />
        </ActModal>
    );
}
