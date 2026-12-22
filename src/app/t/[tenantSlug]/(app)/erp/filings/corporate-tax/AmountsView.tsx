'use client';

/** The amounts a person states for the year (Inflect Business P19): adjustments of the result, losses of earlier years, advances paid. */
import { CIT_ENTRY_KINDS } from '@/lib/erp/cit/contract';
import type { CitPageProps } from './CorporateTaxClient';
import { EntrySection } from './EntrySection';

export function AmountsView(page: CitPageProps) {
    return (
        <div className="space-y-section">
            {CIT_ENTRY_KINDS.map((kind) => (
                <EntrySection key={kind} {...page} entryKind={kind} />
            ))}
        </div>
    );
}
