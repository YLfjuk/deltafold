import type { PropsWithChildren } from "react";

type Props = {
	title: string;
	description: string;
};

export function DocumentLayout(props: PropsWithChildren<Props>) {
	const { title, description, children } = props;

	return (
		<div className={"mx-auto w-full max-w-3xl px-4 pt-10 pb-16 sm:px-6"}>
			<header className={"mb-6 border-b pb-6"}>
				<h1 className={"text-3xl font-bold tracking-tight"}>{title}</h1>
				<p className={"mt-2 text-muted-foreground"}>{description}</p>
			</header>
			<div className={"prose max-w-none"}>{children}</div>
		</div>
	);
}
