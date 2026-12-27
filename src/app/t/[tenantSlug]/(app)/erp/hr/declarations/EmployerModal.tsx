'use client';

/** The employer's row in the table of minimum insurable incomes, which every record of form 1 states (Inflect Business P24). */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { DECLARATIONS_PATH } from '@/lib/erp/declarations/declarations-ui';
import { HrDialog } from '../HrDialog';
import { useDeclarationSend } from './use-declarations';
import { useHrT } from '../use-hr-ui';

export interface EmployerDetail {
    readonly bookId: string;
    readonly activityRow: string | null;
    readonly version: number | null;
}

export function EmployerModal({ detail, onDone, onReread, onClose }: { detail: EmployerDetail; onDone: () => void; onReread: () => void; onClose: () => void }) {
    const t = useHrT();
    const send = useDeclarationSend();
    const [row, setRow] = useState(detail.activityRow ?? '');
    return (
        <HrDialog
            id="erp-declaration-employer"
            title={t('erp.declarations.employer.title')}
            description={t('erp.declarations.employer.desc')}
            submitLabel={t('erp.declarations.employer.submit')}
            version={detail.version}
            send={(expectedVersion) => {
                const activityRow = row.trim();
                if (!/^[1-9]\d{0,2}$/.test(activityRow)) return t('erp.declarations.employer.wrong');
                return send(`${DECLARATIONS_PATH}/employer`, { bookId: detail.bookId, activityRow, expectedVersion }, 'PUT');
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <FormField label={t('erp.declarations.employer.row')} description={t('erp.declarations.employer.rowHint')} required>
                <Input id="erp-declaration-employer-row" inputMode="numeric" maxLength={3} autoComplete="off" value={row} onChange={(e) => setRow(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}
