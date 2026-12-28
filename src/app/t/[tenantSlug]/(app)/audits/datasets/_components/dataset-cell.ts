'use client';

/** One stored cell in the reader's words (Infleqt Audit 6b): the store has `-1234.5`, `2025-12-31` and `OUT`. */
import { useCallback } from 'react';

import { columnTypeOf, type DatasetColumn } from '@/lib/audit-datasets/kinds';

import { useDatasetWords } from './dataset-ui';

export function useDatasetCell(): (column: DatasetColumn, value: string | null) => string {
    const { t, decimal, day } = useDatasetWords();
    return useCallback(
        (column, value) => {
            if (value === null) return '';
            switch (columnTypeOf(column)) {
                case 'numeric':
                    // A quantity as it is; a price or an amount as money is written.
                    return decimal(value, column === 'quantity' ? 0 : 2);
                case 'date':
                    return day(value);
                case 'flow':
                    return t(`flowName.${value}`);
                case 'text':
                    return value;
            }
        },
        [t, decimal, day],
    );
}
