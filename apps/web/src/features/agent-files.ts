import { siteConfig } from "@/configs/site";
import { mcpRoute } from "@/features/mcp";
import { docsPackages, docsRoute, latestSnapshot } from "@/lib/docs";
import { changelogPages, docsSections, markdownCopyUrl } from "@/lib/docs/server";

const license = `${siteConfig.name} is free and open source under the MIT license. Its source is at ${siteConfig.repositoryUrl}.`;

const whenToUse = [
	`## When to use ${siteConfig.name}`,
	"",
	"- A TypeScript package whose users should move between any two supported versions, forward or back, rather than only to the next release.",
	"- Changes whose migrations can be written as handlers, so the upgrade path between two versions can be planned and run.",
	"- Changelogs and upgrade guides that should come from the same history that drives the migrations.",
	"- Workspace releases whose version bumps and changelogs follow from declared changes, with `@deltafold/release`.",
	"",
	`The planner never reads or writes your consumers' files. The handlers you supply do. ${siteConfig.name} builds on Effect: install it with \`pnpm add ${siteConfig.name} effect\`.`,
	"",
];

/**
 * `/llms.txt`: one section per docs tab, such as General and each package. Package versions
 * link to their own `llms.txt` instead of listing every page.
 */
export function llmsIndex(): string {
	return [
		`# ${siteConfig.name}`,
		"",
		`> ${siteConfig.description}`,
		"",
		license,
		"",
		...whenToUse,
		...docsSections(),
		"## Tools",
		"",
		`- [MCP server](${mcpRoute}): Streamable HTTP, protocol version 2026-07-28. Lists packages, resolves migration guides, searches the docs, and returns any docs page as Markdown.`,
		"- [Upgrade calculator](/upgrade): The upgrade guide between two versions of a package.",
		"",
		"## Optional",
		"",
		"- [Docs index](/docs/llms.txt): The docs sections above, without the rest of this file.",
		"- [All docs](/llms-full.txt): Every page of every version in one file.",
		"- [Changelogs](/changelog/llms.txt): The changelog of each package.",
		"- [Blog](/blog/llms.txt): Every post.",
		"",
	].join("\n");
}

/** `/index.md`: the home page for agents. */
export function homeMarkdown(): string {
	return [
		`# ${siteConfig.name}`,
		"",
		`> ${siteConfig.description}`,
		"",
		license,
		"",
		...whenToUse,
		"## Packages",
		"",
		...docsPackages.map(({ folder, name, description }) => {
			const version = latestSnapshot(folder) ?? "next";
			return `- [${name}](${docsRoute}/packages/${folder}/versions/${version}/llms.txt): ${description}`;
		}),
		"",
		"## Next",
		"",
		"- [Docs index](/llms.txt): Every docs page, the MCP server, and the other files for agents.",
		"",
	].join("\n");
}

/** `/changelog/llms.txt`: the changelog page of each package, as Markdown. */
export function changelogIndex(): string {
	return [
		`# ${siteConfig.name} changelogs`,
		"",
		`> Every release of every ${siteConfig.name} package.`,
		"",
		...changelogPages().map(
			({ name, page }) =>
				`- [${name}](${markdownCopyUrl(page.url)}): ${page.data.description ?? ""}`,
		),
		"",
	].join("\n");
}
