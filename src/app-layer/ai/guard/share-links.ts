/**
 * AI Guard: the links people share documents by (#6809).
 *
 * SharePoint, Google, Notion, Teams and a few others name a document in its link
 * by a long random id, which to a rule that looks for long random words is a
 * secret. One such link in a list of work items ended the assistant's turn for
 * everybody who asked about that list.
 *
 * `withoutDocumentIds` takes the ID out and leaves the rest of the link where it
 * was, so everything else in it is read as any text is: a signature, a token or
 * a key in the query or the fragment stays a finding, on these hosts too. An id
 * is taken out only where all of this holds, asked of the PARSED link and never
 * of "contains sharepoint.com":
 *
 *   - `https`, no user name or password, no port;
 *   - the host IS the document host, or ends with a dot and it;
 *   - the id stands where that host puts one, in the shape that host gives it.
 *
 * What remains possible: a secret written in the place and the shape of an id.
 * Only the generic rule for random words reads links this way. The rules for
 * keys of a known provider, tokens and private keys read the whole text.
 */

interface DocumentHost {
    readonly host: RegExp;
    /** Where the id stands in what follows the host: path, query and fragment, as written. */
    readonly id: RegExp;
}

/** An id ends where the link does, or its next part begins. */
const END = '(?=$|[/?&#.,;:!])';

const DOCUMENT_HOSTS: readonly DocumentHost[] = [
    // `/:w:/s/Team/<id>`, `/:x:/g/personal/<person>/<id>`; an id begins with E or I.
    { host: /(?:^|\.)sharepoint\.com$/, id: new RegExp(`(?<=^/:[a-z]:/[a-z]/(?:personal/)?[^/?#]{1,120}/)[EI][\\w-]{39,63}${END}`) },
    { host: /^1drv\.ms$/, id: new RegExp(`(?<=^/[a-z]/(?:c/[0-9a-f]{16}/)?)(?:s!|[EI])[\\w-]{20,63}${END}`) },
    // `/document/d/<id>`, `/forms/d/e/<id>`, `/file/d/<id>`, `/drive/folders/<id>`, `/open?id=<id>`.
    { host: /^docs\.google\.com$/, id: new RegExp(`(?<=^/[a-z]{3,20}/(?:u/\\d/)?d/(?:e/)?)(?:1|0B|2PACX-1v)[\\w-]{20,90}${END}`) },
    { host: /^drive\.google\.com$/, id: new RegExp(`(?<=^/(?:file/d/|drive/(?:u/\\d/)?folders/|(?:open|uc)\\?(?:export=[a-z]{1,10}&)?id=))(?:1|0B)[\\w-]{20,60}${END}`) },
    // `/Title-Of-The-Page-<32 hex>`: the title stays, and is read as words.
    { host: /(?:^|\.)notion\.(?:so|site|com)$/, id: new RegExp(`(?<=-)[0-9a-f]{32}${END}(?<=^/[^?#]{0,300})`) },
    // `19:<id>@thread.tacv2`, `19:meeting_<id>@thread.v2`, mostly percent-encoded.
    { host: /^teams\.(?:microsoft\.com|live\.com|cloud\.microsoft)$/, id: /(?<=^\/l\/[a-z-]{4,20}\/19(?::|%3a))(?:meeting_)?[\w-]{20,80}(?=(?:@|%40)thread\.)/i },
    { host: /^forms\.(?:office\.com|microsoft\.com|cloud\.microsoft)$/, id: /(?<=^\/pages\/responsepage\.aspx\?id=)[\w-]{40,200}(?=$|[&#])/i },
    // The place of a line in a pull request.
    { host: /^github\.com$/, id: /(?<=^\/[^?#]{1,200}#diff-)[0-9a-f]{64}(?:[LR]\d{1,7}(?:-[LR]\d{1,7})?)?$/ },
    { host: /(?:^|\.)figma\.com$/, id: new RegExp(`(?<=^/(?:file|design|board|proto|slides)/)[0-9A-Za-z]{20,24}${END}`) },
];

/** As long as a shared link may be. What a longer one has behind that is read as the text it is. */
const LINK = /\bhttps:\/\/[^\s"'`<>\\()[\]{}|*]{4,2048}/g;

function hostOf(link: string): string | null {
    try {
        const url = new URL(link);
        return url.username === '' && url.password === '' && url.port === '' ? url.hostname : null;
    } catch {
        return null;
    }
}

export function withoutDocumentIds(text: string): string {
    return text.replace(LINK, (link) => {
        const host = hostOf(link);
        const known = host === null ? undefined : DOCUMENT_HOSTS.find((d) => d.host.test(host));
        if (!known) return link;
        // The host as WRITTEN ends at the first slash; the parsed one says whose it is.
        const at = link.indexOf('/', 'https://'.length);
        return at < 0 ? link : link.slice(0, at) + link.slice(at).replace(known.id, '');
    });
}
