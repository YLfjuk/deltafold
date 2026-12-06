import { Link } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { latestSnapshot } from "@/lib/docs";
import { Section } from "./section";

type PackageCard = {
	readonly name: string;
	readonly description: string;
	/** The folder under `/docs/packages/` and `packages/`. */
	readonly folder: string;
};

const packages: ReadonlyArray<PackageCard> = [
	{
		name: "deltafold",
		description:
			"Declares versions and changes, resolves upgrade plans, runs handlers, and renders changelogs and upgrade guides.",
		folder: "deltafold",
	},
	{
		name: "@deltafold/release",
		description:
			"Plans package bumps, keeps shared version groups aligned, updates dependent ranges, and writes version files.",
		folder: "release",
	},
	{
		name: "@deltafold/typescript",
		description:
			"Edits TypeScript, JavaScript, and JSON files during migrations with the TypeScript compiler API.",
		folder: "typescript",
	},
	{
		name: "@deltafold/cli",
		description:
			"The deltafold command line, built with the same toolkit that packages use for their own migrators.",
		folder: "cli",
	},
];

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
				{packages.map((pkg) => (
					<PackageItem key={pkg.name} {...pkg} />
				))}
			</ul>
		</Section>
	);
}

function PackageItem(props: PackageCard) {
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
					className={"hover:underline"}
					href={`${siteConfig.repositoryUrl}/tree/main/packages/${folder}`}
				>
					Source
				</a>
			</div>
		</li>
	);
}
