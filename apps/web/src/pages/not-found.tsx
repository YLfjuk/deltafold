import { Link } from "@tanstack/react-router";
import { BookOpen, House, SquareTerminal } from "lucide-react";

import type { PointerEvent } from "react";
import { useRef } from "react";

import { HingeBannerBackground } from "@/design/hinge-banner";
import { Button } from "@/design/ui/button";
import { SiteLayout } from "@/layouts/site";

export function NotFound() {
	const sceneRef = useRef<HTMLDivElement>(null);

	function setParallax(x: number, y: number) {
		sceneRef.current?.style.setProperty("--parallax-x", String(x));
		sceneRef.current?.style.setProperty("--parallax-y", String(y));
	}

	function handlePointerLeave() {
		setParallax(0, 0);
	}

	function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
		// Touch has no hover position to follow.
		if (event.pointerType === "touch") return;
		const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
		if (width === 0 || height === 0) return;
		setParallax(
			((event.clientX - left) / width) * 2 - 1,
			((event.clientY - top) / height) * 2 - 1,
		);
	}

	return (
		<SiteLayout>
			<div
				ref={sceneRef}
				className={
					"relative flex flex-1 flex-col items-center justify-center overflow-hidden"
				}
				onPointerLeave={handlePointerLeave}
				onPointerMove={handlePointerMove}
			>
				<HingeBannerBackground />
				<div className={"relative mx-auto max-w-xl px-4 pt-16 pb-24 text-center"}>
					<div className={"relative flex flex-col items-center gap-6"}>
						<div
							aria-hidden
							className={
								"pointer-events-none absolute -inset-x-24 -inset-y-16 bg-scene-scrim"
							}
						/>
						<div className={"relative flex flex-col gap-3"}>
							<p className={"font-mono text-sm text-primary dark:text-fold-upper"}>
								404 · Page not found
							</p>
							<h1 className={"text-3xl font-bold tracking-tight sm:text-4xl"}>
								This page is not in the history
							</h1>
							<p className={"mx-auto max-w-md text-balance text-muted-foreground"}>
								It may have moved to another version of the docs, or it never
								existed. Pick a starting point below.
							</p>
						</div>
						<nav
							aria-label={"Suggested pages"}
							className={"relative flex flex-wrap justify-center gap-3"}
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
			</div>
		</SiteLayout>
	);
}
