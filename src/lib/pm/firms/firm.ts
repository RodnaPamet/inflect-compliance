/**
 * The firms people of a workspace come from, as the pages read them, and how an item's
 * "Waiting on" names one (Islestone module 8.4h). Client-safe.
 *
 * WAITING ON IS ONE FIELD, a person or a firm. Where one value stands for both (a picker, a
 * filter, a lane, a figure) a firm is `firm:<id>` and a person their id, which holds no
 * colon.
 */
import type { MemberAway } from '@/lib/pm/work-items/types';

export const FIRM_NAME_MAX = 100;
/** The firms of a workspace, retired ones among them: a picker holds them all. */
export const FIRMS_PER_WORKSPACE = 500;

/** A firm where one is chosen. A retired one is offered to nobody new, and is named where it stands. */
export interface FirmChoice {
    id: string;
    name: string;
    retired?: true;
}

export interface FirmPerson {
    userId: string;
    name: string | null;
    isGuest: boolean;
    /** They have no seat or are deactivated: still from their firm, and put in no other (8.1d). */
    away?: MemberAway;
}

/** A firm on the Firms page, with its people. */
export interface FirmRow {
    id: string;
    name: string;
    retired: boolean;
    people: FirmPerson[];
}

export interface FirmsData {
    firms: FirmRow[];
    /** The reader makes, renames and retires firms, and says who is from one. */
    mayManage: boolean;
    /** The people of the workspace who are in no firm; empty for a reader who may put nobody in one. */
    without: FirmPerson[];
}

const PREFIX = 'firm:';

export const firmKey = (firmId: string): string => PREFIX + firmId;

/** The firm a value of "Waiting on" names, or null where it names a person or nobody. */
export const firmOfKey = (key: string | null | undefined): string | null => (key?.startsWith(PREFIX) ? key.slice(PREFIX.length) : null);

/** What an item waits on, as one value. */
export const waitingOnKeyOf = (item: { waitingOnUserId?: string | null; waitingOnFirm?: { id: string } | null }): string | null =>
    item.waitingOnFirm ? firmKey(item.waitingOnFirm.id) : (item.waitingOnUserId ?? null);

/** The two columns a value of "Waiting on" is written to: one of them, or neither. */
export function waitingOnColumns(key: string | null): { waitingOnUserId: string | null; waitingOnFirmId: string | null } {
    const waitingOnFirmId = firmOfKey(key);
    return { waitingOnUserId: waitingOnFirmId === null ? key : null, waitingOnFirmId };
}

/** Somebody's name with their firm beside it, so that two people of one name are told apart. */
export const withFirm = (name: string, firm: string | null | undefined): string => (firm ? `${name} · ${firm}` : name);
