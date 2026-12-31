/**
 * What `lib/audit-datasets/column-uses.ts` judges a dataset by, read off its row
 * (Infleqt Audit 7a). Reads nothing itself; whoever calls it has the dataset.
 */
import { isDatasetKind } from '@/lib/audit-datasets/kinds';
import { isTriedAgain } from '@/lib/audit-datasets/summaries';
import { filledColumns, type DatasetFacts } from '@/lib/audit-datasets/column-uses';
import type { DatasetForInventory } from '../repositories/AuditInventoryReadRepository';

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);

/** What the uses of a dataset are judged by. Null: not a kind this release knows. */
export function factsOf(dataset: DatasetForInventory): DatasetFacts | null {
    if (!isDatasetKind(dataset.datasetKind)) return null;
    return {
        id: dataset.id,
        kind: dataset.datasetKind,
        status: dataset.status,
        summaryStatus: dataset.summaryStatus,
        summaryGivenUp: dataset.summaryStatus === 'FAILED' && !isTriedAgain(dataset),
        linesRemoved: dataset.linesRemovedAt !== null,
        filledColumns: filledColumns(dataset.presentColumns, dataset.blankCells, dataset.rowsTotal),
        periodStart: isoDay(dataset.periodStart),
        periodEnd: isoDay(dataset.periodEnd)!,
    };
}
