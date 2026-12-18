'use client';

/**
 * The links a confirmation or a move gives the customer (Inflect Business
 * P08.3d), shown once: the server keeps only their hashes. Each works once,
 * until the meeting starts.
 */
import { useSyncExternalStore } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CopyText } from '@/components/ui/copy-text';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { dateFormattersFor } from '@inflect/ui/lib/format-date';
import { customerLinkUrl } from '@/lib/crm/booking-display';
import { wallClockOf } from '@/lib/crm/booking-slots';
import type { BookingLinkActResult } from './booking-link-ui';

const noSubscribe = () => () => {};

export function NewBookingLinks({ links, timeZone }: { links: BookingLinkActResult['links']; timeZone: string }) {
    const t = useTranslations('modules.crm.bookingLink');
    const dates = dateFormattersFor(useLocale());
    // The address is the page's own origin; there is none while rendering on the server.
    const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
    return (
        <section className="space-y-default" id="crm-booking-new-links" aria-labelledby="crm-booking-new-links-heading">
            <Heading level={3} id="crm-booking-new-links-heading">
                {t('links.title')}
            </Heading>
            <InlineNotice variant="warning">{t('links.shownOnce')}</InlineNotice>
            {links.map((link) => {
                const address = customerLinkUrl(origin, link.token);
                const until = wallClockOf(new Date(link.expiresAt), timeZone);
                return (
                    <FormField
                        key={link.purpose}
                        label={t(`links.purpose.${link.purpose}`)}
                        description={t('links.until', { day: dates.formatDateLong(until.localDate), time: until.localTime, zone: timeZone })}
                    >
                        <CopyText value={address} truncate label={t('links.copy')}>
                            <span id={`crm-booking-new-link-${link.purpose.toLowerCase()}`}>{address}</span>
                        </CopyText>
                    </FormField>
                );
            })}
        </section>
    );
}
