'use client';

/** Open the next month (Inflect Business): one after the last, as the server asks. */
import { useLocale } from 'next-intl';
import { bookPath, monthText } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';

const REFUSALS = {
    ERP_BOOK_ARCHIVED: 'erp.setup.refusal.ERP_BOOK_ARCHIVED',
    ERP_PERIOD_OUT_OF_ORDER: 'erp.setup.refusal.ERP_PERIOD_OUT_OF_ORDER',
} as const;

export function OpenMonthModal({ bookId, periodCode, onClose, onDone }: {
    bookId: string;
    periodCode: string;
    onClose: () => void;
    onDone: (message: string) => void;
}) {
    const t = useErpT();
    const month = monthText(periodCode, useLocale());
    const act = useDocAct('erp-month', REFUSALS);
    async function save() {
        if (await act.send(`${bookPath(bookId)}/periods`, { periodCode })) onDone(t('erp.setup.month.done', { month }));
    }
    return (
        <ActModal
            id="erp-setup-month"
            title={t('erp.setup.month.title', { month })}
            description={t('erp.setup.month.description')}
            confirm={t('erp.setup.month.confirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        />
    );
}
