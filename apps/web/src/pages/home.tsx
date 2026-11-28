import { Hero, InfoCards, Packages, PlaygroundPreview, Showcase } from "@/features/landing";
import type { HighlightedExample } from "@/features/landing";
import { SiteLayout } from "@/layouts/site";

type Props = {
	examples: ReadonlyArray<HighlightedExample>;
};

export function Home(props: Props) {
	const { examples } = props;

	return (
		<SiteLayout>
			<Hero />
			<Showcase examples={examples} />
			<Packages />
			<PlaygroundPreview />
			<InfoCards />
		</SiteLayout>
	);
}
