'use client';

/**
 * Choose the customer an invoice is for. The server searches by name or
 * number, and each answer carries the VAT number and whether an address is
 * written down, so the form can say what is missing before anything is sent.
 */
import { useEffect, useMemo, useState } from 'react';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { customerOfRow, customerSearchPath, type CustomerRowWire, type InvoiceCustomer } from '@/lib/erp/invoices-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useErpT } from '../_shared/use-erp-ui';

/** Typing pauses this long before the server is asked. */
const SEARCH_PAUSE_MS = 250;

export function CustomerPicker({ id, bookId, selected, onSelect }: {
    id: string;
    bookId: string;
    selected: InvoiceCustomer | null;
    onSelect: (customer: InvoiceCustomer | null) => void;
}) {
    const t = useErpT();
    const [typed, setTyped] = useState('');
    const [term, setTerm] = useState('');
    useEffect(() => {
        const timer = setTimeout(() => setTerm(typed), SEARCH_PAUSE_MS);
        return () => clearTimeout(timer);
    }, [typed]);
    const read = useTenantSWR<{ items: CustomerRowWire[] }>(customerSearchPath(bookId, term));
    const options = useMemo<ComboboxOption[] | undefined>(() => read.data?.items.map((c) => ({ value: c.id, label: c.legalName })), [read.data]);
    return (
        <>
            <Combobox
                id={id}
                options={read.error ? [] : options}
                selected={selected ? { value: selected.id, label: selected.legalName } : null}
                setSelected={(o) => {
                    const row = o ? read.data?.items.find((c) => c.id === o.value) : undefined;
                    if (row) onSelect(customerOfRow(row));
                }}
                shouldFilter={false}
                onSearchChange={setTyped}
                placeholder={t('erp.invoices.form.chooseCustomer')}
                searchPlaceholder={t('erp.invoices.form.searchCustomers')}
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                caret
            />
            {read.error && (
                <p className="text-xs text-content-error" role="alert">
                    {t('erp.invoices.loadFailed')}
                </p>
            )}
        </>
    );
}
