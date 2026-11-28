import { Link } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import { BookOpen, SquareTerminal } from "lucide-react";

import { baseOptions } from "@/layouts/base";

export function Home() {
	return (
		<HomeLayout {...baseOptions()}>
			<main
				className={"mx-auto flex max-w-2xl flex-1 flex-col justify-center gap-6 px-4 py-16"}
			>
				<h1 className={"text-4xl font-semibold tracking-tight"}>
					Plan migrations between any two versions of your package.
				</h1>
				<p className={"text-fd-muted-foreground"}>
					Declare changes, actions, and migrations once. deltafold plans the route between
					versions, runs your handlers, and renders changelogs and upgrade guides from the
					same history.
				</p>
				<div className={"flex flex-wrap gap-3"}>
					<Link
						className={
							"inline-flex items-center gap-2 rounded-md bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground"
						}
						to={"/docs/$"}
						params={{ _splat: "" }}
					>
						<BookOpen aria-hidden className={"size-4"} />
						Read the docs
					</Link>
					<Link
						className={
							"inline-flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-medium"
						}
						to={"/playground"}
					>
						<SquareTerminal aria-hidden className={"size-4"} />
						Open the playground
					</Link>
				</div>
			</main>
		</HomeLayout>
	);
}
