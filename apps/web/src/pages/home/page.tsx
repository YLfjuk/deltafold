import { SiteLayout } from "@/layouts/site";
import { Hero } from "./hero";
import type { HighlightedExample } from "./highlight";
import { InfoCards } from "./info-cards";
import { Packages } from "./packages";
import { PlaygroundPreview } from "./playground-preview";
import { Showcase } from "./showcase";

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
