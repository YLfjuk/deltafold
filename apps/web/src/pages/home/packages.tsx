import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";

import { siteConfig } from "@/configs/site";
import { docsPackages, latestSnapshot } from "@/lib/docs";
import type { DocsPackage } from "@/lib/docs";
import { Section } from "./section";

export function Packages() {
	return (
		<Section
			title={"Packages"}
			aside={
				<span className={"font-mono text-xs text-subtle-foreground"}>
					/docs/packages/&lt;pkg&gt;/versions/&lt;v&gt;
				</span>
			}
		>
			<ul className={"grid gap-3 sm:grid-cols-2"}>
				{docsPackages.map((pkg) => (
					<PackageItem key={pkg.name} {...pkg} />
				))}
			</ul>
		</Section>
	);
}

function PackageItem(props: DocsPackage) {
	const { name, description, folder } = props;
	// The newest snapshot is the newest release with docs, so `next` stands in before the first one.
	const version = latestSnapshot(folder);

	return (
		<li className={"flex flex-col gap-2 rounded-lg border bg-card p-4"}>
			<div className={"flex items-center justify-between gap-2"}>
				<span className={"truncate font-mono text-sm font-bold"}>{name}</span>
				<span
					className={
						"shrink-0 rounded-md border bg-secondary px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
					}
				>
					{version === undefined ? "unreleased" : `${version} · next`}
				</span>
			</div>
			<p className={"text-sm text-muted-foreground"}>{description}</p>
			<div className={"mt-auto flex items-center gap-2.5 pt-1 text-sm font-medium text-link"}>
				<Link
					className={"hover:underline"}
					to={"/docs/$"}
					params={{ _splat: `packages/${folder}/versions/${version ?? "next"}` }}
				>
					Docs
				</Link>
				<span aria-hidden className={"h-3.5 w-px shrink-0 bg-border-strong"} />
				{version !== undefined && (
					<>
						<Link
							className={"hover:underline"}
							to={"/docs/$"}
							params={{ _splat: `packages/${folder}/changelog` }}
						>
							Changelog
						</Link>
						<span aria-hidden className={"h-3.5 w-px shrink-0 bg-border-strong"} />
					</>
				)}
				<a
					className={"inline-flex items-center gap-0.5 hover:underline"}
					href={`${siteConfig.repositoryUrl}/tree/main/packages/${folder}`}
				>
					Source
					<ArrowUpRight aria-hidden className={"size-3.5"} />
				</a>
			</div>
		</li>
	);
}
