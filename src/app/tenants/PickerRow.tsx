/** One place to go in a workspace picker: its name, what the person is there, and an arrow. */
export function PickerRow({ href, name, detail }: { href: string; name: string; detail?: string }) {
    return (
        <a
            href={href}
            className="flex items-center justify-between rounded-lg border border-border-subtle bg-bg-default px-5 py-4 hover:bg-bg-muted/50 transition-colors"
        >
            <div>
                <p className="font-medium text-content-default">{name}</p>
                {detail && <p className="text-sm text-content-muted">{detail}</p>}
            </div>
            <svg
                className="h-4 w-4 text-content-muted"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
            >
                <path d="M6 3l5 5-5 5" />
            </svg>
        </a>
    );
}
