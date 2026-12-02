import { Link } from "@tanstack/react-router";

import releaseManifest from "@deltafold/release/package.json" with { type: "json" };
import deltafoldManifest from "deltafold/package.json" with { type: "json" };
import { siteConfig } from "@/configs/site";
import { Section } from "./section";

type PackageCard = {
	readonly name: string;
	readonly description: string;
	/** The published version with docs, or undefined before the first release. */
	readonly version: string | undefined;
	/** The folder under `/docs/packages/`. */
	readonly docs: string | undefined;
	readonly source: string;
};

const packages: ReadonlyArray<PackageCard> = [
	{
		name: deltafoldManifest.name,
		description:
			"Declares versions and changes, resolves upgrade plans, runs handlers, and renders changelogs and upgrade guides.",
		version: deltafoldManifest.version,
		docs: "deltafold",
		source: "packages/deltafold",
	},
	{
		name: releaseManifest.name,
		description:
			"Plans package bumps, keeps shared version groups aligned, updates dependent ranges, and writes version files.",
		version: releaseManifest.version,
		docs: "release",
		source: "packages/release",
	},
	{
		name: "@deltafold/typescript",
		description:
			"Edits TypeScript, JavaScript, and JSON files during migrations with the TypeScript compiler API.",
		version: undefined,
		docs: undefined,
		source: "packages/typescript",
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
			<ul className={"grid gap-3 sm:grid-cols-2 lg:grid-cols-3"}>
				{packages.map((pkg) => (
					<li
						key={pkg.name}
						className={"flex flex-col gap-2 rounded-lg border bg-card p-4"}
					>
						<div className={"flex items-center justify-between gap-2"}>
							<span className={"truncate font-mono text-sm font-bold"}>
								{pkg.name}
							</span>
							<span
								className={
									"shrink-0 rounded-md border bg-secondary px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
								}
							>
								{pkg.version === undefined ? "unreleased" : `${pkg.version} · next`}
							</span>
						</div>
						<p className={"text-sm text-muted-foreground"}>{pkg.description}</p>
						<div
							className={
								"mt-auto flex items-center gap-2.5 pt-1 text-sm font-medium text-link"
							}
						>
							{pkg.docs !== undefined && pkg.version !== undefined && (
								<>
									<Link
										className={"hover:underline"}
										to={"/docs/$"}
										params={{
											_splat: `packages/${pkg.docs}/versions/${pkg.version}`,
										}}
									>
										Docs
									</Link>
									<span
										aria-hidden
										className={"h-3.5 w-px shrink-0 bg-border-strong"}
									/>
									<Link
										className={"hover:underline"}
										to={"/docs/$"}
										params={{ _splat: `packages/${pkg.docs}/changelog` }}
									>
										Changelog
									</Link>
									<span
										aria-hidden
										className={"h-3.5 w-px shrink-0 bg-border-strong"}
									/>
								</>
							)}
							<a
								className={"hover:underline"}
								href={`${siteConfig.repositoryUrl}/tree/main/${pkg.source}`}
							>
								Source
							</a>
						</div>
					</li>
				))}
			</ul>
		</Section>
	);
}
