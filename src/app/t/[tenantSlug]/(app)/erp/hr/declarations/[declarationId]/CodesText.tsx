'use client';

import { useHrT } from '../../use-hr-ui';

/** The authority's codes for one person's record. A refusal of a whole file names nobody, and that is said rather than left blank. */
export function CodesText({ refused, codes }: { refused: boolean; codes: readonly string[] }) {
    const t = useHrT();
    if (codes.length > 0) return <span className="break-words tabular-nums">{codes.join(', ')}</span>;
    return <span className="text-content-muted">{t(refused ? 'erp.declarations.records.notSaidWhich' : 'erp.hr.common.none')}</span>;
}
