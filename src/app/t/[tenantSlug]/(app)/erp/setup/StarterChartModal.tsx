'use client';

/** Put the usual Bulgarian chart of accounts into a company's books (Inflect Business). */
import { bookPath } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';

const REFUSALS = {
    ERP_BOOK_ARCHIVED: 'erp.setup.refusal.ERP_BOOK_ARCHIVED',
    ERP_PERIOD_NOT_OPEN: 'erp.setup.refusal.ERP_PERIOD_NOT_OPEN',
} as const;

export function StarterChartModal({ bookId, onClose, onDone }: { bookId: string; onClose: () => void; onDone: (message: string) => void }) {
    const t = useErpT();
    const act = useDocAct('erp-chart', REFUSALS);
    async function save() {
        const answer = await act.send<{ created: number }>(`${bookPath(bookId)}/starter-chart`, {});
        if (answer) onDone(t('erp.setup.chart.done', { count: answer.created }));
    }
    return (
        <ActModal
            id="erp-setup-chart-form"
            title={t('erp.setup.chart.title')}
            description={t('erp.setup.chart.description')}
            confirm={t('erp.setup.chart.confirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        />
    );
}
