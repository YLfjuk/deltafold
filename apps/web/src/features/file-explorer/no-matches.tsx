import { SearchX } from "lucide-react";

import { Button } from "@/design/button";

type Props = {
	query: string;
	onClear: () => void;
};

export function NoMatches(props: Props) {
	const { query, onClear } = props;

	return (
		<div
			className={
				"flex flex-1 flex-col items-center justify-center gap-3 px-4 py-10 text-center"
			}
		>
			<div
				className={
					"flex size-10 items-center justify-center rounded-lg border bg-secondary text-subtle-foreground"
				}
			>
				<SearchX aria-hidden className={"size-4"} />
			</div>
			<div className={"flex max-w-full flex-col gap-1"}>
				<p className={"text-sm font-medium text-foreground"}>No matching files</p>
				<p className={"text-xs text-balance text-muted-foreground"}>
					Nothing matched{" "}
					<span className={"font-mono break-all text-foreground"}>{query}</span>.
				</p>
			</div>
			<Button size={"sm"} type={"button"} variant={"outline"} onClick={onClear}>
				Clear filter
			</Button>
		</div>
	);
}
