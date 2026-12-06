import { Link } from "@tanstack/react-router";
import { ArrowRight, BookOpen } from "lucide-react";

import { siteConfig } from "@/configs/site";
import { Button } from "@/design/button";
import { CopyCommand } from "./copy-command";

export function Hero() {
	return (
		<section className={"relative overflow-hidden border-b bg-hero-glow"}>
			<HeroLines />
			<div className={"relative mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:py-28"}>
				<div className={"max-w-2xl"}>
					<h1 className={"text-4xl font-bold tracking-tight sm:text-5xl"}>
						Version history{" "}
						<span
							className={
								"bg-linear-to-r from-fold-upper to-fold-output bg-clip-text text-transparent"
							}
						>
							you can run.
						</span>
					</h1>
					<p className={"mt-5 text-lg text-muted-foreground"}>
						Define changes, shortcuts, and migration handlers in TypeScript.{" "}
						{siteConfig.name} resolves the upgrade paths your package history declares,
						runs the migrations, bumps workspace packages, and writes changelogs.
					</p>
					<div className={"mt-8 flex flex-wrap items-center gap-3"}>
						<Button asChild>
							<Link to={"/playground"}>
								Try the playground
								<ArrowRight aria-hidden className={"size-4"} />
							</Link>
						</Button>
						<Button asChild variant={"outline"}>
							<Link to={"/docs/$"} params={{ _splat: "" }}>
								<BookOpen aria-hidden className={"size-4"} />
								Read the docs
							</Link>
						</Button>
						<CopyCommand command={"pnpm add deltafold effect"} />
					</div>
					<p className={"mt-6 text-sm text-subtle-foreground"}>
						Free and open source under the{" "}
						<a
							className={"underline-offset-4 hover:text-foreground hover:underline"}
							href={`${siteConfig.repositoryUrl}/blob/main/LICENSE`}
						>
							MIT license
						</a>
						.
					</p>
				</div>
			</div>
		</section>
	);
}

function HeroLines() {
	return (
		<svg
			aria-hidden
			className={"pointer-events-none absolute inset-0 size-full"}
			viewBox={"0 0 728 240"}
			preserveAspectRatio={"none"}
			fill={"none"}
		>
			<g strokeWidth={2}>
				<line
					className={"stroke-fold-upper opacity-20"}
					x1={0}
					y1={28}
					x2={390}
					y2={128}
					strokeDasharray={"8 8"}
					vectorEffect={"non-scaling-stroke"}
				/>
				<line
					className={"stroke-fold-lower opacity-25"}
					x1={0}
					y1={224}
					x2={390}
					y2={128}
					strokeDasharray={"8 8"}
					vectorEffect={"non-scaling-stroke"}
				/>
				<line
					className={"stroke-fold-output opacity-25"}
					x1={390}
					y1={128}
					x2={728}
					y2={128}
					strokeWidth={2.5}
					vectorEffect={"non-scaling-stroke"}
				/>
				<line
					className={"stroke-current opacity-5"}
					x1={455}
					y1={0}
					x2={325}
					y2={240}
					strokeWidth={1.5}
					vectorEffect={"non-scaling-stroke"}
				/>
			</g>
		</svg>
	);
}
