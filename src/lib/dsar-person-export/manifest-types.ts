/**
 * What a one-person export does with each column that can name a person (F4
 * step 2; the plan is the "Plan: export everything held about one person").
 *
 * Every model with such a column is classified in its owner's manifest, and
 * `tests/guardrails/person-export-manifest.test.ts` fails when a new one is
 * not: the export stays complete as the product grows.
 *
 *   SUBJECT  the row is about the person (their membership, their employment,
 *            their contact record): its own fields are exported.
 *   NAMED    the row names the person in a role (owner, assignee, approver,
 *            who recorded it): the export lists the record, the role and its
 *            dates, not the record's contents.
 *   KEY      a keyed hash of an address or a number, by which the person's
 *            records are found: it is searched, never exported.
 *   leftOut  neither searched nor exported, with the reason, which the
 *            export's cover file repeats.
 *   via      the column names a row of another model of the same manifest
 *            (`{ via: 'ErpEmployment' }`): the rows whose column names one of
 *            the person's own rows of that model are theirs too, and come with
 *            their own fields (a payslip of the person's employment).
 *
 * A column named like a stamp of who did something (`…ByUserId`,
 * `…ById`, `actorUserId`) is NAMED unless its model says otherwise, so a
 * manifest lists only the columns that need a decision.
 *
 * @module lib/dsar-person-export/manifest-types
 */
export const SUBJECT = 'SUBJECT' as const;
export const NAMED = 'NAMED' as const;
export const KEY = 'KEY' as const;

export type PersonColumnUse =
    | typeof SUBJECT
    | typeof NAMED
    | typeof KEY
    | { readonly leftOut: string }
    | { readonly via: string };

/** Model name to its person columns and what the export does with each. */
export type PersonExportManifest = Readonly<Record<string, Readonly<Record<string, PersonColumnUse>>>>;

/** A column name that reads as a stamp of who did something: NAMED unless listed. */
export const STAMP_COLUMN = /(?:By(?:User)?Id|^actorUserId)$/;
