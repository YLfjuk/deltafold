import type { PropsWithChildren, ReactNode } from "react";

type Props = {
	title: string;
	/** Shown across from the title, such as tabs or a short note. */
	aside?: ReactNode;
};

/** A homepage section with a heading row. */
export function Section(props: PropsWithChildren<Props>) {
	const { title, aside, children } = props;

	return (
		<section className={"border-b"}>
			<div className={"mx-auto max-w-6xl px-4 py-12 sm:px-6"}>
				<div className={"mb-5 flex flex-wrap items-center justify-between gap-3"}>
					<h2 className={"text-xl font-bold tracking-tight"}>{title}</h2>
					{aside}
				</div>
				{children}
			</div>
		</section>
	);
}
