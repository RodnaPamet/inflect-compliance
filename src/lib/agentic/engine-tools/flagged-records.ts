/**
 * WHICH RECORD held what the guard flagged in a tool's result, by its key (#6809).
 *
 * "Something in what I read was flagged" leaves the person who asked about forty
 * work items with nothing to open. The result says whose each text is, so the
 * records are read again one by one.
 *
 * ONLY A KEY LEAVES HERE (`WEB-12`), and only one in the shape of a key: never
 * the text that was flagged, nor a title, which may be that text. It is a key the
 * tool has just returned to the caller, so whoever the tool ran for may see it.
 * Nobody else may be shown it: another reader of an agent's run need not see that
 * record, which is why it is on the flag and not in the run's message.
 *
 * Engine-neutral, like everything in this folder.
 */
import { scanEgress, scanInjection } from '@/app-layer/ai/guard';
import { stringEdges } from '@/app-layer/ai/guard/own-texts';
import { isKnownMcpTool, moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';

/** Every key this product gives a record: a task's, a risk's, a work item's. */
const KEY = /^[A-Z][A-Z0-9]{0,31}-[1-9]\d{0,8}$/;
const NAMED_AT_MOST = 3;

const keyIn = (value: unknown): string | null => (typeof value === 'string' && KEY.test(value) ? value : null);

/** Every text of `value`, under the key of the record it stands in. A search hit has its key as its subtitle. */
function sortByRecord(value: unknown, record: string | null, into: Map<string, string[]>): void {
    if (typeof value === 'string') {
        if (record === null) return;
        const texts = into.get(record);
        if (texts) texts.push(value);
        else into.set(record, [value]);
    } else if (typeof value === 'object' && value !== null) {
        const { key, subtitle } = value as { key?: unknown; subtitle?: unknown };
        const at = Array.isArray(value) ? record : (keyIn(key) ?? keyIn(subtitle) ?? record);
        for (const part of Object.values(value)) sortByRecord(part, at, into);
    }
}

const isFlagged = (texts: readonly string[]): boolean => {
    const read = JSON.stringify(texts);
    return scanInjection(read, stringEdges(read)).verdict !== 'clean' || scanEgress(read).verdict !== 'clean';
};

function atFault(args: Readonly<Record<string, unknown>>, data: unknown): readonly string[] {
    const byRecord = new Map<string, string[]>();
    sortByRecord(data, null, byRecord);
    const named = [...byRecord].filter(([, texts]) => isFlagged(texts)).map(([key]) => key);
    if (named.length > 0) return named.slice(0, NAMED_AT_MOST);
    // The comments of one item do not say its key: whoever asked for them did.
    const asked = Object.values(args).map(keyIn).filter((key) => key !== null);
    return byRecord.size === 0 && asked.length === 1 ? asked : [];
}

/**
 * The keys of the records at fault, at most three. Empty where none can be named:
 * a text of no record, a finding of another guard than the patterns, or a tool
 * that is not this product's, whose "key" may be anything. It never throws, since
 * it is asked while the flag is being recorded, and a flag without a name is one.
 */
export function flaggedRecords(tool: string, args: Readonly<Record<string, unknown>>, payload: string): readonly string[] {
    if (!isKnownMcpTool(tool) && moduleOfMcpTool(tool) === null) return [];
    try {
        return atFault(args, JSON.parse(payload));
    } catch {
        return [];
    }
}
