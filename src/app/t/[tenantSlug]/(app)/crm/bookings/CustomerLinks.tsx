'use client';

/**
 * The customer's booking links (Inflect Business P08.3c), shown once: the
 * server keeps only their hashes. Each works once and lapses when the hold
 * does (confirm) or when the meeting starts (reschedule, cancel). Nothing is
 * sent: the seller passes the address on.
 */
import { useSyncExternalStore } from 'react';
import { CopyText } from '@/components/ui/copy-text';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { wallClockOf } from '@/lib/crm/booking-slots';
import { useCrmT } from '../_shared/use-crm-ui';
import { customerLinkUrl } from './bookings-ui';

export type CustomerLinkPurpose = 'CONFIRM' | 'RESCHEDULE' | 'CANCEL';
export interface CustomerLink {
    purpose: CustomerLinkPurpose;
    token: string;
    expiresAt: string;
}

const noSubscribe = () => () => {};

export function CustomerLinks({ links, timeZone }: { links: CustomerLink[]; timeZone: string }) {
    const t = useCrmT();
    // The address is the page's own origin; there is none while rendering on the server.
    const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
    return (
        <div className="space-y-default" id="crm-booking-links">
            <InlineNotice variant="warning">{t('crm.bookings.links.shownOnce')}</InlineNotice>
            {links.map((link) => {
                const address = customerLinkUrl(origin, link.token);
                const until = wallClockOf(new Date(link.expiresAt), timeZone);
                return (
                    <FormField
                        key={link.purpose}
                        label={t(`crm.bookings.links.purpose.${link.purpose}`)}
                        description={t('crm.bookings.links.until', { day: formatDate(until.localDate), time: until.localTime, zone: timeZone })}
                    >
                        <CopyText value={address} truncate label={t('crm.bookings.links.copy')}>
                            <span id={`crm-booking-link-${link.purpose.toLowerCase()}`}>{address}</span>
                        </CopyText>
                    </FormField>
                );
            })}
        </div>
    );
}
