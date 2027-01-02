/**
 * What НОИ's numbers and changes are called, in both languages (Inflect
 * Business P32.1): shortened from the code lists beside НОИ's schemas.
 * One copy for the screens and the control sheet. Client-safe.
 *
 * @module lib/erp/benefits/noi-words
 */
import type { Capacity, ChangeKind } from './noi-codes';

export type SheetLocale = 'bg' | 'en';
export type Words = Readonly<Record<SheetLocale, string>>;
const w = (bg: string, en: string): Words => ({ bg, en });

export const CAPACITY_WORDS: Readonly<Record<Capacity, Words>> = {
    1: w('майка', 'mother'),
    2: w('баща', 'father'),
    3: w('баба', 'grandmother'),
    4: w('дядо', 'grandfather'),
    7: w('лице, при което е настанено детето (чл. 26 ЗЗД)', 'person the child is placed with (чл. 26 ЗЗД)'),
    12: w('съпруг на лице, при което е настанено детето (чл. 26 ЗЗД)', 'spouse of the person the child is placed with (чл. 26 ЗЗД)'),
    8: w('настойник', 'guardian'),
    9: w('осиновител на дете до 5 години (съпруг на осиновителката)', "adopter of a child under 5 (the adoptive mother's spouse)"),
    10: w('осиновителка на дете до 5 години', 'adoptive mother of a child under 5'),
    11: w('осиновител, който сам е осиновил дете до 5 години', 'single adoptive father of a child under 5'),
    13: w('баща на дете до 8 години', 'father of a child under 8'),
    14: w('осиновител на дете до 8 години', 'adoptive father of a child under 8'),
};

export const LEAVE_WORDS: Readonly<Record<number, Words>> = {
    1: w('чл. 163, ал. 1: бременност и раждане', 'чл. 163, ал. 1: pregnancy and birth'),
    13: w('чл. 163, ал. 7: настанено дете, до 410 дни', 'чл. 163, ал. 7: a child placed in care, up to 410 days'),
    3: w('чл. 163, ал. 8: баща при раждане, до 15 дни', 'чл. 163, ал. 8: father at a birth, up to 15 days'),
    14: w('чл. 164б, ал. 8: осиновител при осиновяване, до 15 дни', 'чл. 164б, ал. 8: adoptive father at an adoption, up to 15 days'),
    4: w('чл. 163, ал. 10, изр. 1: баща след 6-ия месец на детето', "чл. 163, ал. 10, изр. 1: father, after the child's sixth month"),
    22: w('чл. 163, ал. 10, изр. 2: родител на майката, бащата е неизвестен', "чл. 163, ал. 10, изр. 2: the mother's parent, father unknown"),
    23: w('чл. 163, ал. 10, изр. 3: родител на майката или бащата, бащата е починал', 'чл. 163, ал. 10, изр. 3: a grandparent, father deceased'),
    16: w('чл. 163, ал. 12: съпруг на лице, при което е настанено дете', 'чл. 163, ал. 12: spouse of the person the child is placed with'),
    5: w('чл. 164, ал. 1: майка, осиновителка или самотен осиновител, дете до 2 години', 'чл. 164, ал. 1: mother or single adopter, child under 2'),
    6: w('чл. 164, ал. 3: баща, осиновител, баба или дядо, дете до 2 години', 'чл. 164, ал. 3: father, adoptive father or grandparent, child under 2'),
    7: w('чл. 164а, ал. 1 и 2: настанено дете до 2 години', 'чл. 164а, ал. 1 and 2: a child under 2 placed in care'),
    8: w('чл. 164б, ал. 1: осиновителка, дете до 5 години', 'чл. 164б, ал. 1: adoptive mother, child under 5'),
    9: w('чл. 164б, ал. 2, изр. 1: осиновител след 6-ия месец от предаването', 'чл. 164б, ал. 2, изр. 1: adoptive father, six months after the child was handed over'),
    24: w('чл. 164б, ал. 2, изр. 2: родител на осиновител, осиновителят е починал', "чл. 164б, ал. 2, изр. 2: an adopter's parent, adoptive father deceased"),
    20: w('чл. 164б, ал. 3: родител на самотна осиновителка', "чл. 164б, ал. 3: a single adoptive mother's parent"),
    10: w('чл. 164б, ал. 5, изр. 1: самотен осиновител, дете до 5 години', 'чл. 164б, ал. 5, изр. 1: single adoptive father, child under 5'),
    21: w('чл. 164б, ал. 5, изр. 2: родител на самотен осиновител', "чл. 164б, ал. 5, изр. 2: a single adoptive father's parent"),
    26: w('чл. 164в, ал. 1: баща или осиновител, дете до 8 години', 'чл. 164в, ал. 1: father or adoptive father, child under 8'),
    11: w('чл. 167, ал. 1, изр. 1: баща или осиновител при смърт или болест на майката', 'чл. 167, ал. 1, изр. 1: father or adoptive father, mother deceased or ill'),
    25: w('чл. 167, ал. 1, изр. 2: родител на майката или бащата', 'чл. 167, ал. 1, изр. 2: a grandparent'),
    17: w('чл. 167, ал. 2: родител на майката или бащата при тежко заболяване', 'чл. 167, ал. 2: a grandparent, in a severe illness'),
    18: w('чл. 167, ал. 3: родител на майката, майката е починала или тежко болна', "чл. 167, ал. 3: the mother's parent, mother deceased or severely ill"),
    19: w('чл. 167, ал. 4: родител на самотен осиновител', "чл. 167, ал. 4: a single adopter's parent"),
    12: w('чл. 167, ал. 5: настойник, баба или дядо, родителите са починали', 'чл. 167, ал. 5: guardian or grandparent, parents deceased'),
};

export const CHANGE_WORDS: Readonly<Record<ChangeKind, Words>> = {
    INSURED_DIED: w('Лицето, на което се изплаща обезщетението, е починало', 'The person paid the benefit died'),
    RELATIVE_DIED: w('Болният член на семейството е починал', 'The sick relative died'),
    CHILD_DIED: w('Детето е починало', 'The child died'),
    EMPLOYMENT_ENDED: w('Правоотношението е прекратено', 'The employment ended'),
    PAID_LEAVE: w('Лицето ползва платен годишен отпуск', 'Paid annual leave was taken'),
    LEAVE_ENDED: w('Отпускът за детето е прекратен', 'The leave for the child ended'),
    LEAVE_TAKEN: w('Разрешен е отпуск за детето', 'Leave for the child was granted'),
    WORK_STARTED: w('Лицето е започнало работа по време на отпуска', 'The person started work during the leave'),
    CHILD_GIVEN_FOR_ADOPTION: w('Детето е дадено за осиновяване', 'The child was given for adoption'),
    CHILD_IN_STATE_CARE: w('Детето е на пълна държавна издръжка', 'The child is in full state care'),
    CHILD_IN_NURSERY: w('Детето е в детско заведение или ясла', 'The child attends a nursery or a kindergarten'),
    CHILD_IN_SCHOOL: w('Детето е в детска градина или училище', 'The child attends a kindergarten or a school'),
    ADOPTION_ENDED: w('Осиновяването е прекратено', 'The adoption ended'),
    CHILD_PLACED: w('Детето е настанено при близки, роднини или приемно семейство', 'The child was placed with relatives or a foster family'),
    CHILD_IN_PROGRAMME: w('Детето се отглежда от лице по програма за майчинство', 'Somebody in a motherhood support programme cares for the child'),
    PARENTAL_RIGHTS_LOST: w('Лицето е лишено от родителски права', 'The person lost parental rights'),
    PARENTAL_RIGHTS_LIMITED: w('Родителските права са ограничени', 'Parental rights were limited'),
    AGREED_BIRTH_LEAVE: w('Дадено е съгласие друг да ползва отпуска при раждане', 'The leave at birth was agreed to somebody else'),
    AGREED_ADOPTION_LEAVE: w('Дадено е съгласие друг да ползва отпуска при осиновяване', 'The leave at adoption was agreed to somebody else'),
    AGREED_CHILDCARE_LEAVE: w('Дадено е съгласие друг да ползва отпуска за отглеждане', 'The childcare leave was agreed to somebody else'),
    MOTHER_INSURANCE_ENDED: w('Осигуряването на майката или осиновителката е прекратено', "The mother's insurance ended"),
    GUARDIANSHIP_ENDED: w('Настойничеството е прекратено', 'The guardianship ended'),
    PLACEMENT_ENDED: w('Настаняването на детето е прекратено', "The child's placement ended"),
    MARRIAGE_ENDED: w('Бракът е прекратен', 'The marriage ended'),
    NOT_ONE_HOUSEHOLD: w('Бащата не живее в едно домакинство с майката', 'The father no longer shares a household with the mother'),
    OTHER: w('Друго обстоятелство', 'Another change'),
    ACCOUNT_CHANGED: w('Лицето е декларирало друга сметка', 'The person declared another account'),
};
