import { cn } from "cn";

import type { PropsWithChildren } from "react";

const accentClasses = { upper: "bg-fold-upper", lower: "bg-fold-lower" } as const;

type Props = {
	title: string;
	accent: keyof typeof accentClasses;
};

export function InfoCard(props: PropsWithChildren<Props>) {
	const { title, accent, children } = props;

	return (
		<div className={"rounded-lg border bg-card p-4"}>
			<h2 className={"mb-2 flex items-center gap-2 text-sm font-bold"}>
				<span
					aria-hidden
					className={cn("h-3.5 w-1 shrink-0 rounded-sm", accentClasses[accent])}
				/>
				{title}
			</h2>
			<p className={"text-sm text-muted-foreground"}>{children}</p>
		</div>
	);
}
