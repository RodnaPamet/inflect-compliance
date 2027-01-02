/**
 * WHAT A YEAR'S CLOSE STORED AS JSON, READ BACK (Inflect Business P35).
 *
 * A JSON column says nothing about what is in it. Each reader looks at the shape
 * it needs and narrows to the type that was written. Statements without their
 * lines are refused, never read as a year of zeros.
 */
import type { ActivityContent, ActivityDetails } from './activity-report/worksheet';
import type { CitFacts } from './cit/contract';
import type { FilingFinding } from './filing/contract';
import type { StoredComparatives, StoredStatements } from './statements/content';
import type { InventoryAreaResult, ResultAllocation } from './year-end/rules';

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A list whose every row is a record naming itself by `key`. */
const isListBy = (v: unknown, key: string): boolean => Array.isArray(v) && v.every((row: unknown) => isRecord(row) && typeof row[key] === 'string');

const isCitFacts = (v: unknown): v is CitFacts => isRecord(v) && typeof v.activity === 'string';
const isStatements = (v: unknown): v is StoredStatements => isRecord(v) && Array.isArray(v.balanceSheet) && Array.isArray(v.incomeStatement);
const isComparatives = (v: unknown): v is StoredComparatives => isRecord(v) && typeof v.source === 'string' && Array.isArray(v.lines);
const isActivityContent = (v: unknown): v is ActivityContent => isRecord(v) && typeof v.contract === 'string' && Array.isArray(v.figures);
const isActivityDetails = (v: unknown): v is ActivityDetails => isRecord(v) && Object.values(v).every(isRecord);
const isFindings = (v: unknown): v is readonly FilingFinding[] => isListBy(v, 'code');
const isAllocations = (v: unknown): v is readonly ResultAllocation[] => isListBy(v, 'code');
const isAreas = (v: unknown): v is readonly InventoryAreaResult[] => isListBy(v, 'area');

/** Null for a year nobody stated anything about. */
export const storedCitFacts = (json: unknown): CitFacts | null => (isCitFacts(json) ? json : null);
/** Stated to have had no activity. Nothing stated is not that. */
export const statedNoActivity = (json: unknown): boolean => storedCitFacts(json)?.activity === 'NONE';

export function storedStatements(json: unknown): StoredStatements {
    if (!isStatements(json)) throw new TypeError('Stored statements without their lines.');
    return json;
}
export function storedComparatives(json: unknown): StoredComparatives {
    if (!isComparatives(json)) throw new TypeError('Stored comparatives without their lines.');
    return json;
}
/** Null for a report filed without a worksheet. */
export const storedActivityContent = (json: unknown): ActivityContent | null => (isActivityContent(json) ? json : null);
export const storedActivityDetails = (json: unknown): ActivityDetails => (isActivityDetails(json) ? json : {});
export const storedFindings = (json: unknown): readonly FilingFinding[] => (isFindings(json) ? json : []);
export const storedAllocations = (json: unknown): readonly ResultAllocation[] => (isAllocations(json) ? json : []);
/** Null for a year whose count is not owed. */
export const storedAreas = (json: unknown): readonly InventoryAreaResult[] | null => (isAreas(json) ? json : null);
