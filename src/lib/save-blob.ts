/** How long the file keeps its address: a browser may still be writing a large one long after the click. */
const ADDRESS_KEPT_MS = 60_000;

/** Save a file the browser already holds under `name`. Client only. */
export function saveBlob(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), ADDRESS_KEPT_MS);
}
