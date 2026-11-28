import { Link } from "@tanstack/react-router";
import { BookOpen, House, SquareTerminal } from "lucide-react";

import { HingeMark } from "@/design/hinge-mark";
import { Button } from "@/design/ui/button";
import { SiteLayout } from "@/layouts/site";

export function NotFound() {
	return (
		<SiteLayout>
			<div className={"relative flex flex-1 items-center overflow-hidden bg-hero-glow"}>
				<div
					className={
						"relative mx-auto flex max-w-xl flex-col items-center gap-6 px-4 py-24 text-center"
					}
				>
					<div
						className={
							"flex size-20 items-center justify-center rounded-2xl border border-border-strong bg-card"
						}
					>
						<HingeMark className={"size-12"} />
					</div>
					<div className={"flex flex-col gap-3"}>
						<p className={"font-mono text-sm text-fold-upper"}>
							404 · no route to this page
						</p>
						<h1 className={"text-3xl font-bold tracking-tight sm:text-4xl"}>
							This page is not in the history
						</h1>
						<p className={"text-muted-foreground"}>
							It may have moved to another version of the docs, or it never existed.
							Pick a starting point below.
						</p>
					</div>
					<nav
						aria-label={"Suggested pages"}
						className={"flex flex-wrap justify-center gap-3"}
					>
						<Button asChild>
							<Link to={"/"}>
								<House aria-hidden className={"size-4"} />
								Home
							</Link>
						</Button>
						<Button asChild variant={"outline"}>
							<Link to={"/docs/$"} params={{ _splat: "" }}>
								<BookOpen aria-hidden className={"size-4"} />
								Docs
							</Link>
						</Button>
						<Button asChild variant={"outline"}>
							<Link to={"/playground"}>
								<SquareTerminal aria-hidden className={"size-4"} />
								Playground
							</Link>
						</Button>
					</nav>
				</div>
			</div>
		</SiteLayout>
	);
}
