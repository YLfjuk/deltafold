import { Hero } from "./hero";
import type { HighlightedExample } from "./highlight";
import { InfoCard } from "./info-card";
import { Packages } from "./packages";
import { PlaygroundPreview } from "./playground-preview";
import { Showcase } from "./showcase";

type Props = {
	examples: ReadonlyArray<HighlightedExample>;
};

export function Home(props: Props) {
	const { examples } = props;

	return (
		<>
			<Hero />
			<Showcase examples={examples} />
			<Packages />
			<PlaygroundPreview />
			<section>
				<div className={"mx-auto grid max-w-6xl gap-3 px-4 py-12 sm:px-6 md:grid-cols-2"}>
					<InfoCard accent={"upper"} title={"Versioned docs"}>
						Each package keeps live <code className={"text-foreground"}>next</code> docs
						beside frozen snapshots of selected releases under{" "}
						<code className={"text-foreground"}>
							/docs/packages/&lt;pkg&gt;/versions/&lt;v&gt;
						</code>
						. Pages on <code className={"text-foreground"}>next</code> link to the same
						page in the latest release, or to its overview when the page is new.
					</InfoCard>
					<InfoCard accent={"lower"} title={"Docs for agents"}>
						<code className={"text-foreground"}>/llms.txt</code> lists every page and{" "}
						<code className={"text-foreground"}>/llms-full.txt</code> holds them all in
						one file. Each docs page also has a Markdown copy under{" "}
						<code className={"text-foreground"}>/llms.mdx/docs/</code>.
					</InfoCard>
				</div>
			</section>
		</>
	);
}
