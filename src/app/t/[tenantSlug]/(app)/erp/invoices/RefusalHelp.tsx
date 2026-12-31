'use client';

/** Where the last refusal is put right, opened beside the form so that nothing typed is lost. */
import { useEffect } from 'react';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { placeToFix } from '@/lib/erp/invoices-ui';
import { useErpT } from '../_shared/use-erp-ui';

export function RefusalHelp({ id, reason, customerId }: { id: string; reason: string | null; customerId: string | null }) {
    const t = useErpT();
    const href = useTenantHref();
    const place = placeToFix(reason);
    // The sentence stands under a long form: bring it into view.
    useEffect(() => {
        if (reason) document.getElementById(`${id}-error`)?.scrollIntoView?.({ block: 'center' });
    }, [id, reason]);
    if (place === null || (place === 'customer' && !customerId)) return null;
    return (
        <p className="text-sm">
            <a
                href={href(place === 'setup' ? '/erp/setup' : `/erp/customers?customer=${customerId}`)}
                target="_blank"
                rel="noopener"
                className="text-content-emphasis underline"
                id={`${id}-fix`}
            >
                {t(place === 'setup' ? 'erp.invoices.fix.setup' : 'erp.invoices.fix.customer')}
            </a>
        </p>
    );
}
