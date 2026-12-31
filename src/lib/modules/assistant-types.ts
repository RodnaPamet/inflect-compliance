/**
 * What a granted module tells the in-product assistant about itself
 * (Islestone module 6.4a).
 *
 * The assistant is Platform and one: it has the module's tools already,
 * through the one tool registry. What it lacks without this is everything
 * around them: that the module's subject is its business too, which record a
 * page of the module shows, what a first question there could be, and how to
 * name a tool to a person. A module declares that as data here, and nothing of
 * a model or of the engine.
 *
 * Read by the server (the prompt, the page context) and by the sheet in the
 * browser (starters, words), so a declaration imports nothing heavy: the
 * module's pages and rail stay in its manifest, which only the server's half
 * reads (`src/app-layer/ai/assistant/module-scope.ts`).
 */

/** A record a page of the module is about, as its address names it. */
export interface ModuleAssistantRecord {
    /** Its kind as the model reads it: a slug, `work-item`. */
    readonly kind: string;
    /**
     * The reference in one path segment, in its canonical form, or `null` for
     * anything that is not one. Strict, since the address comes from the
     * browser and what this returns stands in the prompt: a key or an id,
     * never words.
     */
    ref(segment: string): string | null;
}

/**
 * A record an answer may link (Islestone module 6.4b): what the browser is
 * told of it, and so never a title or another word somebody wrote.
 */
export interface ModuleAnswerRecord {
    /** One of the module's `recordPages`. */
    readonly kind: string;
    readonly id: string;
    /** What it is called in an answer and in its page's address: a key. */
    readonly ref: string;
}

/** The same, as one read of this turn returned it. */
export interface ModuleSeenRecord extends ModuleAnswerRecord {
    /** The other thing an answer may call it: a project's name. Read by the server to find it in the answer, and sent nowhere. */
    readonly name?: string;
    /** Its text was read (6.4e), so the answer rests on it and links it, named or not. */
    readonly read?: true;
}

/**
 * A page of the module an answer's figures can be seen on (6.4e). Made of ids
 * and keys by the server, like a record.
 */
export interface ModuleAnswerView {
    /** What the page is: `views.<key>` under the module's `texts`. */
    readonly key: string;
    /** Its path after `/t/<slug>`, with the filters that page takes. */
    readonly path: string;
}

/**
 * A list the module showed the person who asked for it (roadmap 7.3): an address
 * of ids and fixed words, and the words the person searched by. What it is
 * filtered by is read again by the module's card, as the reader.
 */
export interface ModuleShownList {
    /** Its page after `/t/<slug>`, with the filters. */
    readonly path: string;
    /** What was asked for and no filter says, as the model passed it on. Shown as text. */
    readonly leftOut: readonly string[];
    /** What the filters do otherwise than was asked, by codes the module has words for. */
    readonly notes: readonly string[];
}

/** A first question offered on an empty conversation. */
export interface ModuleAssistantStarter {
    /** Its text: `starters.<key>` under the module's `texts`. */
    readonly key: string;
    /** One of the module's keys: offered only to a person who holds it. */
    readonly permission: string;
    /**
     * The pages it is offered on, matched against the path after `/t/<slug>`.
     * An item open beside a page counts as that item's own page.
     */
    readonly on: RegExp;
}

export interface ModuleAssistant {
    /**
     * The module's key that opens it. A person without it is offered none of
     * the module's read tools, so nothing here is said to them or about it.
     */
    readonly permission: string;
    /**
     * The keys of its everyday writes, those its proposing tools ask for. A
     * person who holds one may use the assistant for the module (Islestone
     * module 6.4d, `assistant-access.ts`), whatever their role in inflect.
     */
    readonly writes: readonly string[];
    /** What the assistant is introduced for, beside compliance: `project management`. */
    readonly field: string;
    /** What the scope rule admits, as a noun phrase after "Answer only about this tenant's …". */
    readonly subject: string;
    /**
     * Fixed lines of the prompt, one string a rule. Never a workspace's own
     * text: what people wrote reaches the model only as the result of a
     * guarded read. `me` is the asking member's id, `besideCompliance` whether
     * this assistant is about the compliance product too: a rule that tells the
     * two apart is no use where there is only one. `holds` is what the person
     * may do: a rule about tools they are not offered is not said to them.
     * `offers` is which tools this turn has (7.1b), for a rule about one that
     * waits for more than a key, such as a skill's evaluation record; where
     * nobody says, it has none of those.
     */
    guidance(me: string, besideCompliance: boolean, holds: (permission: string) => boolean, offers?: (tool: string) => boolean): readonly string[];
    /** Its questions turn on today's date and none of its tools tells it, so the prompt does. */
    readonly needsToday?: true;
    /**
     * An answer made from its tools is held to what they returned (gate H7,
     * `not-read.ts`): the keys, dates and figures it adds are named beside it.
     */
    readonly namesNotRead?: true;
    /** What a person typed into a search of its pages is not passed on: there it can be a telephone number or somebody's name. */
    readonly hidesSearch?: true;
    /** By the name of a parameter in the module's page templates (`workItemKey`). A page with one that is not here is not described. */
    readonly records: Readonly<Record<string, ModuleAssistantRecord>>;
    /** The one kind of record the module opens beside a page, and where that record's own page is. */
    readonly beside: { readonly kind: string; readonly page: string };
    /** A page's filters by the name the module's list tool gives them, where the two differ. */
    readonly filterNames: Readonly<Record<string, string>>;
    /** By the kind of a record an answer may link: the page of one is this path and its `ref`. */
    readonly recordPages: Readonly<Record<string, string>>;
    /**
     * The records one successful result of the module's read tool `tool`
     * returned. Read from the fields that carry an id and a key, and never out
     * of a text, where anybody may have written another record's key.
     */
    recordsIn(tool: string, result: unknown): readonly ModuleSeenRecord[];
    /** The pages where the figures of one successful result can be seen (6.4e), as strictly read. */
    viewsIn(tool: string, result: unknown): readonly ModuleAnswerView[];
    /** The module's list tool, and the page that shows what one call of it read. */
    readonly list: {
        readonly tool: string;
        /**
         * The page's path after `/t/<slug>`, with its filters; `null` where an
         * argument has no filter there, since a page that shows more than was
         * read, or something else, is not "this list". `seen` are the records
         * of this turn, for a page known by its record's key.
         */
        page(args: Readonly<Record<string, unknown>>, seen: readonly ModuleSeenRecord[]): string | null;
        /** The module's tool that shows a person the list they asked for (7.3), if it has one. */
        readonly shows?: {
            readonly tool: string;
            /** The list one result shows; `null` where the request was not clear and it shows none. */
            shown(result: unknown): ModuleShownList | null;
        };
    };
    readonly starters: readonly ModuleAssistantStarter[];
    /**
     * The module's words for the sheet, a path in `messages/*.json`:
     * `starters.<key>` and `tools.<tool name>`.
     */
    readonly texts: string;
}
