/**
 * Where due reminders go (Inflect Business P16.3b).
 *
 * Real delivery is off: no email, SMS or letter leaves the product. The only
 * destination is this in-process test sink, keyed by the reminder's id, so a
 * reminder delivered twice (a retry after the row was not marked sent) is
 * one message. Turning real delivery on is a later step with its own
 * sub-processor and consent review; it is a reviewed diff here, never an
 * environment variable.
 *
 * @module lib/erp/reminder-sink
 */

/** Real reminder delivery. Off: only the test sink receives reminders. */
export const ERP_REMINDER_DELIVERY_ACTIVE = false;

export interface ErpReminderMessage {
    reminderId: string;
    tenantId: string;
    customerId: string;
    stage: string;
    dueDay: string;
    outstandingMinor: number;
    currency: string;
    documentRef: string | null;
    /** What the letter also asks for, in cents of a euro, and the hash of the text a person read. Null where there is none. */
    lateInterestMinor: number | null;
    collectionCostMinor: number | null;
    reviewHash: string | null;
}

const delivered = new Map<string, ErpReminderMessage>();
const attempts = new Map<string, number>();

/**
 * Deliver to the test sink; the same reminder twice is one message. Every
 * call is counted, so a test can tell a sender that delivered twice from a
 * sink that forgave it: a real channel would not.
 */
export function deliverToTestSink(message: ErpReminderMessage): string {
    attempts.set(message.reminderId, (attempts.get(message.reminderId) ?? 0) + 1);
    if (!delivered.has(message.reminderId)) delivered.set(message.reminderId, { ...message });
    return `test-sink:${message.reminderId}`;
}

/** How many times a reminder was handed to the sink (tests). */
export function testSinkAttempts(reminderId: string): number {
    return attempts.get(reminderId) ?? 0;
}

/** What the test sink holds, oldest first. */
export function testSinkMessages(): ErpReminderMessage[] {
    return [...delivered.values()];
}

/** Empty the test sink (tests). */
export function clearTestSink(): void {
    delivered.clear();
    attempts.clear();
}
