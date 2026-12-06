import type { ParsedSelection, Selection } from "@/features/upgrade-guide";
import { UpgradeCalculator } from "@/features/upgrade-guide";

type Props = {
	description: string;
	parsed: ParsedSelection;
	onChange: (selection: Selection) => void;
};

export function Upgrade(props: Props) {
	const { description, parsed, onChange } = props;

	return (
		<div className={"mx-auto w-full max-w-6xl px-4 pt-10 pb-16 sm:px-6"}>
			<header className={"mb-6 border-b pb-6"}>
				<h1 className={"text-3xl font-bold tracking-tight"}>Upgrade calculator</h1>
				<p className={"mt-2 text-muted-foreground"}>{description}</p>
			</header>
			<UpgradeCalculator parsed={parsed} onChange={onChange} />
		</div>
	);
}
