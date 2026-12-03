// Adapted from the Fumadocs changelog timeline (`fumadocs add changelog`, MIT license).
// Entries arrive as HTML rendered on the server, so the browser needs no Markdown parser.
import type { TimelineEntry } from "./load";

type Props = {
	entries: ReadonlyArray<TimelineEntry>;
};

const monthFormat = new Intl.DateTimeFormat("en-US", {
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});
const dayFormat = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	timeZone: "UTC",
});

/** Releases grouped by month, newest first, on a vertical line. */
export function ChangelogTimeline(props: Props) {
	const { entries } = props;

	const months = new Map<string, TimelineEntry[]>();
	for (const entry of entries.toSorted((a, b) => b.date.getTime() - a.date.getTime())) {
		const month = monthFormat.format(entry.date);
		const items = months.get(month);
		if (items) items.push(entry);
		else months.set(month, [entry]);
	}

	return (
		<div className={"flex flex-col gap-8"}>
			{Array.from(months, ([month, items]) => (
				<section key={month}>
					<h2
						className={
							"sticky top-14 z-1 bg-background/80 py-4 text-sm font-medium text-muted-foreground backdrop-blur-sm"
						}
					>
						{month}
					</h2>
					<ol className={"ms-3 border-s ps-6"}>
						{items.map((entry) => (
							<TimelineItem key={entry.id} entry={entry} />
						))}
					</ol>
				</section>
			))}
		</div>
	);
}

type TimelineItemProps = {
	entry: TimelineEntry;
};

function TimelineItem(props: TimelineItemProps) {
	const { entry } = props;

	return (
		<li id={entry.id} className={"scroll-mt-28 pb-10 last:pb-0"}>
			<time
				className={"relative mb-2 block text-xs font-medium text-fold-upper tabular-nums"}
				dateTime={entry.date.toISOString()}
			>
				<span
					aria-hidden
					className={
						"absolute -start-6 top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-fold-upper ring-4 ring-background"
					}
				/>
				{dayFormat.format(entry.date)}
			</time>
			<h3 className={"mb-3 font-mono font-semibold"}>
				{entry.url === undefined ? (
					entry.title
				) : (
					<a className={"hover:text-link"} href={entry.url}>
						{entry.title}
					</a>
				)}
			</h3>
			<div
				className={"prose prose-sm text-muted-foreground"}
				// Server-rendered from the package changelogs in the repository.
				dangerouslySetInnerHTML={{ __html: entry.html }}
			/>
		</li>
	);
}
