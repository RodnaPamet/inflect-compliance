/**
 * One counted figure on a campaign's page (Inflect Business P09.2b, P09.3b):
 * a label and the server's number, nothing computed here.
 */
export function CampaignFigure({ id, label, value }: { id: string; label: string; value: number }) {
    return (
        <div className="rounded-lg border border-border-subtle px-3 py-2" id={id}>
            <p className="text-xs text-content-muted">{label}</p>
            <p className="text-lg font-semibold tabular-nums text-content-default">{value}</p>
        </div>
    );
}
