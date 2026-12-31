/**
 * A customer's booking link page (Inflect Business P08.3d).
 *
 *   - It is shown in its workspace's language, so it gets its own catalogue,
 *     and that catalogue carries every namespace anything on the page reads
 *     (otherwise a nested provider shows message keys where text should be).
 *   - Every refusal the link's API gives by name reads as a sentence of the
 *     page's own, in that language: the server's English never reaches the
 *     customer.
 *   - The address a seller passes on opens this page.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { reachFrom } from '../../helpers/client-import-graph';
import { REPO_ROOT } from '../../helpers/repo-files';
import { workspaceMessages } from '@/lib/i18n/workspace-text';
import { BOOKING_LINK_MESSAGE_PATHS } from '@/app/crm-booking/[token]/booking-link-messages';
import {
    BOOKING_LINK_REFUSALS,
    bookingLinkApiPath,
    cannotMove,
    linkCanAct,
    refusalKeyOf,
    refusalMovesTheBooking,
    type BookingLinkView,
} from '@/app/crm-booking/[token]/booking-link-ui';
import { CRM_BOOKING_LINK_PATH, customerLinkUrl } from '@/lib/crm/booking-display';

const PAGE_DIR = path.join(REPO_ROOT, 'src/app/crm-booking/[token]');
const CLIENT = path.join(PAGE_DIR, 'BookingLinkClient.tsx');

function namespacesReadFrom(file: string): string[] {
    const source = fs.readFileSync(file, 'utf8');
    const found: string[] = [];
    for (const m of source.matchAll(/useTranslations\(\s*(?:(['"])([^'"]*)\1)?\s*\)/g)) {
        found.push(m[2] ?? '');
    }
    return found;
}

function at(messages: Record<string, unknown>, dotted: string): unknown {
    return dotted.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), messages);
}

describe("the booking link page's own catalogue", () => {
    it('carries every namespace the page, and everything it renders, reads', () => {
        const reach = reachFrom([CLIENT]);
        const uncovered: string[] = [];
        let read = 0;
        for (const file of reach.reached.keys()) {
            for (const ns of namespacesReadFrom(file)) {
                read++;
                const covered = ns !== '' && BOOKING_LINK_MESSAGE_PATHS.some((p) => ns === p || ns.startsWith(`${p}.`));
                if (!covered) uncovered.push(`${ns || '(whole catalogue)'} — ${reach.via(file)}`);
            }
        }
        // The page and its two parts read their own namespace at least: a walk
        // that found nothing would pass while checking nothing.
        expect(read).toBeGreaterThanOrEqual(3);
        expect(uncovered).toEqual([]);
    });

    it.each(['en', 'bg'])('finds every path in the %s catalogue, and nothing else of CRM', async (locale) => {
        const messages = await workspaceMessages(locale, BOOKING_LINK_MESSAGE_PATHS);
        const full = (await import(`../../../messages/${locale}.json`)).default as Record<string, unknown>;
        for (const p of BOOKING_LINK_MESSAGE_PATHS) {
            expect(at(messages, p)).toEqual(at(full, p));
        }
        // The customer's page carries no other part of CRM's catalogue.
        expect(Object.keys((messages.modules as Record<string, unknown>).crm as object)).toEqual(['bookingLink']);
    });

    it.each(['en', 'bg'])('has a %s sentence for every refusal, every status and every slot state', async (locale) => {
        const messages = await workspaceMessages(locale, BOOKING_LINK_MESSAGE_PATHS);
        const page = at(messages, 'modules.crm.bookingLink') as Record<string, Record<string, unknown>>;
        for (const key of [...BOOKING_LINK_REFUSALS, 'tooMany', 'other']) expect(typeof page.refusal[key]).toBe('string');
        for (const status of ['HELD', 'CONFIRMED', 'EXPIRED', 'CANCELLED', 'RESCHEDULED', 'ATTENDED', 'NO_SHOW']) {
            expect(typeof page.status[status]).toBe('string');
            expect(typeof page.closed[status]).toBe('string');
        }
        for (const state of ['OPEN', 'SCHEDULE_PAUSED', 'SCHEDULE_RETIRED', 'HOST_UNAVAILABLE', 'CALENDAR_NOT_FRESH', 'TOO_MANY_BOOKINGS']) {
            expect(typeof page.slotState[state]).toBe('string');
        }
        for (const purpose of ['CONFIRM', 'RESCHEDULE', 'CANCEL']) expect(typeof page.heading[purpose]).toBe('string');
    });
});

describe('the refusals the page reads', () => {
    it('are exactly the ones the link usecase gives by name', () => {
        const source = fs.readFileSync(path.join(REPO_ROOT, 'src/app-layer/usecases/crm/booking-public.ts'), 'utf8');
        const own = [...source.matchAll(/reason: '(CRM_BOOKING_[A-Z_]+)'/g)].map((m) => m[1]);
        // The three it takes from the team's usecase, imported by name.
        const borrowed = { slotTaken: 'CRM_BOOKING_SLOT_TAKEN', slotNotOffered: 'CRM_BOOKING_SLOT_NOT_OFFERED', calendarNotFresh: 'CRM_BOOKING_CALENDAR_NOT_FRESH' };
        const imports = source.match(/import \{([^}]*)\} from '\.\/bookings';/);
        const imported = new Set((imports?.[1] ?? '').split(',').map((s) => s.trim()));
        for (const name of Object.keys(borrowed)) expect(imported.has(name)).toBe(true);
        expect([...new Set([...own, ...Object.values(borrowed)])].sort()).toEqual([...BOOKING_LINK_REFUSALS].sort());
    });

    it('reads a rate limit, a named refusal and anything else apart', () => {
        expect(refusalKeyOf({ status: 429, reason: null })).toBe('tooMany');
        expect(refusalKeyOf({ status: 409, reason: 'CRM_BOOKING_SLOT_TAKEN' })).toBe('CRM_BOOKING_SLOT_TAKEN');
        expect(refusalKeyOf({ status: 409, reason: 'CRM_BOOKING_COMMAND_REUSED' })).toBe('other');
        expect(refusalKeyOf({ status: 0, reason: null })).toBe('other');
    });

    it('reads the booking again after a refusal that means it moved, and not after one that does not', () => {
        expect(refusalMovesTheBooking('CRM_BOOKING_SLOT_TAKEN')).toBe(true);
        expect(refusalMovesTheBooking('CRM_BOOKING_CALENDAR_CONFLICT')).toBe(true);
        expect(refusalMovesTheBooking('CRM_BOOKING_LINK_NOT_FOUND')).toBe(true);
        expect(refusalMovesTheBooking('tooMany')).toBe(false);
        expect(refusalMovesTheBooking('other')).toBe(false);
    });
});

describe('the link and the page it opens at', () => {
    it('opens the page beside the public route', () => {
        expect(customerLinkUrl('https://app.example', 'cbk_abc')).toBe('https://app.example/crm-booking/cbk_abc');
        expect(fs.existsSync(path.join(REPO_ROOT, `src/app${CRM_BOOKING_LINK_PATH}[token]/page.tsx`))).toBe(true);
        expect(fs.existsSync(path.join(REPO_ROOT, 'src/app/api/crm-booking/[token]/route.ts'))).toBe(true);
    });

    it('asks the API with the token as the address and the week as the only query', () => {
        expect(bookingLinkApiPath('cbk_a-b_c', null)).toBe('/api/crm-booking/cbk_a-b_c');
        expect(bookingLinkApiPath('cbk_a-b_c', '2026-03-29')).toBe('/api/crm-booking/cbk_a-b_c?fromDate=2026-03-29');
    });

    it('says the link can act only while one of its three acts stands', () => {
        const view = (can: BookingLinkView['can']) => ({ can }) as BookingLinkView;
        expect(linkCanAct(view({ confirm: false, reschedule: false, cancel: false }))).toBe(false);
        expect(linkCanAct(view({ confirm: false, reschedule: true, cancel: false }))).toBe(true);
    });

    it('says a meeting cannot be moved only of an unused link to move one that still stands', () => {
        const view = (over: Partial<BookingLinkView>) =>
            ({ purpose: 'RESCHEDULE', linkUsed: false, upcoming: true, can: { confirm: false, reschedule: false, cancel: false }, ...over }) as BookingLinkView;
        expect(cannotMove(view({}))).toBe(true);
        expect(cannotMove(view({ can: { confirm: false, reschedule: true, cancel: false } }))).toBe(false);
        expect(cannotMove(view({ purpose: 'CANCEL' }))).toBe(false);
        expect(cannotMove(view({ linkUsed: true }))).toBe(false);
        expect(cannotMove(view({ upcoming: false }))).toBe(false);
    });
});
