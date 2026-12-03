import { ChangelogTimeline } from "@/features/changelog";
import type { TimelineEntry } from "@/features/changelog";
import { SiteLayout } from "@/layouts/site";

type Props = {
	description: string;
	entries: ReadonlyArray<TimelineEntry>;
};

export function Changelog(props: Props) {
	const { description, entries } = props;

	return (
		<SiteLayout>
			<div className={"mx-auto w-full max-w-3xl px-4 py-16 sm:px-6"}>
				<header className={"mb-6 border-b pb-6"}>
					<h1 className={"text-3xl font-bold tracking-tight"}>Changelog</h1>
					<p className={"mt-2 text-muted-foreground"}>{description}</p>
				</header>
				<ChangelogTimeline entries={entries} />
			</div>
		</SiteLayout>
	);
}
