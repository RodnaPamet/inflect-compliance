/**
 * The Infleqt Audit mark: a "Q" whose tail is a tick (owner decision
 * 2026-12-10). One open ring and one check stroke; the check starts inside
 * the ring and leaves it bottom right, where a Q's tail sits.
 *
 * Decorative: the product name is always rendered beside it as text.
 */
export function InfleqtAuditMark({ className }: { className?: string }) {
    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
            className={className}
            data-testid="infleqt-audit-mark"
        >
            {/* The ring, open where the tail leaves it. */}
            <path d="M18.6 14.9A8 8 0 1 0 14.4 18.9" />
            {/* The tick, as the Q's tail. */}
            <path d="M10.2 13.4l3.4 3.6 7-7.4" />
        </svg>
    );
}
