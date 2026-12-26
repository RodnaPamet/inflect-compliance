/**
 * The guests of a project as the pages read them (Islestone module 8.4g). Client-safe.
 * An address stands here for whoever may invite and end access, and for nobody else.
 */
import type { PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import type { FirmChoice } from '@/lib/pm/firms/firm';
import type { Held } from '@/lib/pm/projects/access';

/** A person of another company who is in the project. */
export interface ProjectGuestData {
    userId: string;
    /** Null when they gave none; then the page says the address to whoever may read it, or "A guest". */
    name: string | null;
    /** Null for a reader who may not change the project's guests. */
    email: string | null;
    level: PmGuestLevel;
    /** The firm they are from (8.4h). */
    firm: string | null;
    since: string;
    /** Who let them in; null when they are no longer known. */
    addedBy: string | null;
    /** Their membership is deactivated: they see nothing until somebody turns it on again. */
    isAway: boolean;
}

/** An invitation nobody has accepted yet. Only whoever may invite is told of one. */
export interface WaitingGuestData {
    inviteId: string;
    email: string;
    level: PmGuestLevel;
    /** The firm they will be from. */
    firm: string | null;
    expiresAt: string;
    /** It would open the project now. False once whoever sent it may no longer invite here, or the level is not given any more. */
    opens: boolean;
}

export interface ProjectGuestsData {
    projectId: string;
    /** Guests are open for this deployment and the workspace. While they are not, those who are here see nothing. */
    on: boolean;
    guests: ProjectGuestData[];
    waiting: WaitingGuestData[];
    /** The reader may invite, change a level and end access, for as long as guests are on. */
    canManage: boolean;
    /** The levels somebody new may get; empty where the reader may invite nobody now. */
    levels: PmGuestLevel[];
    /** The firms somebody new may be from; empty where the reader may invite nobody now, and absent from a release before 8.4h. */
    firms?: FirmChoice[];
}

/** What inviting did. */
export type GuestInvited =
    /** An invitation went out, or could not: then the link is given, this once, to be sent by hand. */
    | { did: 'INVITED'; emailSent: boolean; link: string | null; guests: ProjectGuestsData }
    /** They are a guest of the workspace already, and in the project from now on. */
    | { did: 'ADDED'; emailSent: boolean; guests: ProjectGuestsData };

/** What giving another level did. `emailSent` is false too when nothing changed. */
export interface GuestLevelChanged {
    emailSent: boolean;
    guests: ProjectGuestsData;
}

/** What ending a guest's access to a project ends. */
export interface GuestEnds {
    /** What they hold in the project, by the way of being named. */
    held: Held;
    /** It is the last project they are in, so they leave the workspace with it. */
    leavesWorkspace: boolean;
}

export interface GuestEnded {
    ends: GuestEnds;
    guests: ProjectGuestsData;
}

export interface GuestSettingsData {
    guestsOn: boolean;
    levels: PmGuestLevel[];
    version: number;
    /** Only an Owner of the module changes them. */
    mayChange: boolean;
    /** The guests of the workspace and the invitations that wait, together, and how many there may be. */
    used: number;
    max: number;
}
