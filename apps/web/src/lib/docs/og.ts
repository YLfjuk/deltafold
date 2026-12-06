import { siteConfig } from "@/configs/site";
import type { OgBadge, OgCardData } from "@/lib/og";
import { docsPackages } from "./packages";

export type DocsOgPage = {
	readonly slugs: ReadonlyArray<string>;
	readonly url: string;
	readonly title: string;
	readonly description?: string;
};

const defaultPackageNames: Readonly<Record<string, string>> = Object.fromEntries(
	docsPackages.map((pkg) => [pkg.folder, pkg.name]),
);

export function docsOgCard(
	page: DocsOgPage,
	packageNameByFolder: Readonly<Record<string, string>> = defaultPackageNames,
): OgCardData {
	const description = page.description ?? siteConfig.description;
	const [first, folder, third, version, fifth] = page.slugs;

	if (first === "packages" && folder !== undefined) {
		const packageName = packageNameByFolder[folder] ?? folder;

		if (third === "changelog" && page.slugs.length === 3) {
			return {
				title: `${packageName} changelog`,
				description,
				badges: [
					{ label: packageName, tone: "package" },
					{ label: "Changelog", tone: "amber" },
				],
				footerPath: page.url,
				footerLabel: "Package releases",
				footerTone: "output",
				visual: "changelog",
			};
		}

		if (third === "versions" && version !== undefined) {
			const isApi = fifth === "api";
			const isNext = version === "next";
			const badges: OgBadge[] = [
				{ label: packageName, tone: "package" },
				{ label: isNext ? "next" : version, tone: isNext ? "next" : "released" },
				...(isApi ? [{ label: "API Reference", tone: "api" as const }] : []),
			];

			return {
				title: page.title,
				description,
				badges,
				eyebrow: isApi
					? { primary: "API Reference", secondary: `${packageName} · ${version}` }
					: {
							primary: packageName,
							secondary: isNext ? "Unreleased docs" : `v${version}`,
						},
				footerPath: page.url,
				footerLabel: isApi ? "API Reference" : "Package docs",
				footerTone: isApi ? "lower" : isNext ? "upper" : "output",
			};
		}
	}

	const section = first === "concepts" ? "Concepts" : "Documentation";
	const badges: OgBadge[] =
		first === "concepts"
			? [
					{ label: "Docs", tone: "indigo" },
					{ label: "Concepts", tone: "amber" },
				]
			: [{ label: "Docs", tone: "indigo" }];

	return {
		title: page.title,
		description,
		badges,
		eyebrow: { primary: section, secondary: siteConfig.name },
		footerPath: page.url,
		footerLabel: "Documentation",
		footerTone: "lower",
	};
}
