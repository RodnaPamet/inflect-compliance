/**
 * The files of an export (Islestone module 8.3a). An export is one zip or
 * several, each at most `PART_BYTES` of text and one page more, so what a worker
 * holds in memory does not grow with the workspace. A zip holds one file for each
 * kind that has rows in it, `<kind>.<part>.jsonl`: a JSON object a line. The part's
 * number is in the name, so the zips of one export unpack into one folder. The last
 * zip holds `manifest.json` as well: what was read, when, how many rows of each
 * kind and in which files, and what was left out and why.
 */
import JSZip from 'jszip';

/** The text one part stops at, before it is compressed. A worker has 768 MB for everything it does. */
export const PART_BYTES = 32 * 1024 * 1024;

export class ExportPart {
    private readonly files = new Map<string, Buffer[]>();
    private bytes = 0;

    constructor(readonly number: number) {}

    /** The text held so far, in bytes. */
    get size(): number {
        return this.bytes;
    }

    add(kind: string, rows: readonly Record<string, unknown>[]): void {
        if (rows.length === 0) return;
        const text = Buffer.from(rows.map((row) => `${JSON.stringify(row)}\n`).join(''), 'utf8');
        const name = `${kind}.${this.number}.jsonl`;
        this.files.set(name, [...(this.files.get(name) ?? []), text]);
        this.bytes += text.byteLength;
    }

    addManifest(manifest: Record<string, unknown>): void {
        const text = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
        this.files.set('manifest.json', [text]);
        this.bytes += text.byteLength;
    }

    /** The names of the files of rows, in order. */
    get names(): string[] {
        return [...this.files.keys()].filter((name) => name !== 'manifest.json');
    }

    async zip(at: Date): Promise<Buffer> {
        const zip = new JSZip();
        for (const [name, chunks] of this.files) zip.file(name, Buffer.concat(chunks), { date: at });
        return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    }
}

/** `islestone-export-2027-03-01-2.zip`: the day it was asked for, in the workspace's records' time, and the part. */
export function exportFileName(requestedAt: Date, part: number): string {
    return `islestone-export-${requestedAt.toISOString().slice(0, 10)}-${part}.zip`;
}
