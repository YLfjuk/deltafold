import type * as PageTree from "fumadocs-core/page-tree";

import { siteConfig } from "@/configs/site";
import type { RoutePath } from "@/lib/router";
import { docsPackages } from "./packages";
import { latestSnapshot } from "./released";
import { docsLlms, source } from "./source";
import { docsRoute } from "./urls";

type Version = {
	readonly pkg: string;
	readonly folder: PageTree.Folder;
	/** The URL of the version's overview page. */
	readonly url: string;
};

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

const mcpRoute = "/api/mcp" satisfies RoutePath;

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
				`- [${name}](${markdownUrl(page.url)}): ${page.data.description ?? ""}`,
		),
		"",
	].join("\n");
}

/** The changelog page of each package that has one, in sidebar order. */
export function changelogPages() {
	return docsPackages.flatMap(({ folder, name }) => {
		const page = source.getPage(["packages", folder, "changelog"]);
		return page === undefined ? [] : { name, page };
	});
}

/** Each docs version's `llms.txt`: its path, a title, and its text. */
export function versionIndexes(): ReadonlyArray<{ path: string; title: string; text: string }> {
	return versions().map((version) => ({
		path: `${version.url}/llms.txt`,
		title: `${version.pkg} ${nameOf(version.folder)}`,
		text: versionIndex(version),
	}));
}

/** The link that `llms.txt` files use for a page's Markdown copy. */
function markdownUrl(pageUrl: string): string {
	return `/llms.mdx${pageUrl}`;
}

function docsSections(): ReadonlyArray<string> {
	return rootFolders(source.getPageTree().children).flatMap((folder) => [
		`## ${nameOf(folder)}`,
		"",
		...entries(folder),
		"",
	]);
}

/**
 * Serves `/docs/llms.txt`, `<version>/llms.txt`, `<version>/llms-full.txt`, and `<page>.md`
 * for paths under `/docs`. Returns undefined for other paths.
 */
export async function serveDocsFile(pathname: string): Promise<Response | undefined> {
	if (pathname === `${docsRoute}/llms.txt`) {
		return new Response(
			[
				`# ${siteConfig.name} docs`,
				"",
				`> ${siteConfig.description}`,
				"",
				...docsSections(),
			].join("\n"),
			{ headers: { "Content-Type": "text/plain; charset=utf-8" } },
		);
	}

	if (pathname.endsWith("/llms.txt")) {
		const version = versions().find(({ url }) => `${url}/llms.txt` === pathname);

		if (version === undefined) return undefined;

		return new Response(versionIndex(version), {
			headers: { "Content-Type": "text/plain; charset=utf-8" },
		});
	}

	return docsLlms.serve(pathname);
}

function versionIndex(version: Version): string {
	const { folder, pkg, url } = version;
	const description = typeof folder.description === "string" ? folder.description : "";

	return [
		`# ${pkg} ${nameOf(folder)}`,
		"",
		...(description === "" ? [] : [`> ${description}`, ""]),
		"## Pages",
		"",
		...childrenOf(folder).map((node) => docsLlms.indexNode(node)),
		"",
		"## Optional",
		"",
		`- [All pages](${url}/llms-full.txt): Every page of this version in one file.`,
		"",
	].join("\n");
}

function entries(folder: PageTree.Folder): ReadonlyArray<string> {
	return childrenOf(folder).flatMap((node) => {
		if (node.type !== "folder") return [docsLlms.indexNode(node)];

		if (node.root === "version") {
			const url = versionUrl(node);
			const description = typeof node.description === "string" ? node.description : "";
			const link = `- [${nameOf(node)}](${url}/llms.txt)`;
			return url === undefined ? [] : [description === "" ? link : `${link}: ${description}`];
		}

		// Lists the versions of a package without their `Versions` folder.
		return node.children.some((child) => child.type === "folder" && child.root === "version")
			? entries(node)
			: [docsLlms.indexNode(node)];
	});
}

function versions(): ReadonlyArray<Version> {
	return rootFolders(source.getPageTree().children).flatMap((root) => {
		const found: Array<Version> = [];
		const visit = (folder: PageTree.Folder) => {
			for (const node of folder.children) {
				if (node.type !== "folder") continue;

				const url = node.root === "version" ? versionUrl(node) : undefined;

				if (url !== undefined) found.push({ pkg: nameOf(root), folder: node, url });
				else visit(node);
			}
		};

		visit(root);
		return found;
	});
}

/** Folders that open a docs tab, such as General and each package. */
function rootFolders(nodes: ReadonlyArray<PageTree.Node>): ReadonlyArray<PageTree.Folder> {
	return nodes.flatMap((node) => {
		if (node.type !== "folder") return [];

		return node.root === true ? [node] : rootFolders(node.children);
	});
}

function childrenOf(folder: PageTree.Folder): ReadonlyArray<PageTree.Node> {
	return folder.index === undefined ? folder.children : [folder.index, ...folder.children];
}

function versionUrl(folder: PageTree.Folder): string | undefined {
	return folder.index?.url ?? childrenOf(folder).find((node) => node.type === "page")?.url;
}

function nameOf(node: PageTree.Folder): string {
	return typeof node.name === "string" ? node.name : "";
}
