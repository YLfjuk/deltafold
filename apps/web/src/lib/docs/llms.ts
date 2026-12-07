import type * as PageTree from "fumadocs-core/page-tree";

import { siteConfig } from "@/configs/site";
import { docsPackages } from "./packages";
import { docsLlms, source } from "./source";
import { docsRoute } from "./urls";

type Version = {
	readonly pkg: string;
	readonly folder: PageTree.Folder;
	/** The URL of the version's overview page. */
	readonly url: string;
};

/** The changelog page of each package that has one, in sidebar order. */
export function changelogPages() {
	return docsPackages.flatMap(({ folder, name }) => {
		const page = source.getPage(["packages", folder, "changelog"]);
		return page === undefined ? [] : { name, page };
	});
}

export function versionIndexes(): ReadonlyArray<{ path: string; title: string; text: string }> {
	return versions().map((version) => ({
		path: `${version.url}/llms.txt`,
		title: `${version.pkg} ${nameOf(version.folder)}`,
		text: versionIndex(version),
	}));
}

/** The link that `llms.txt` files use for a page's Markdown copy. */
export function markdownCopyUrl(pageUrl: string): string {
	return `/llms.mdx${pageUrl}`;
}

/** The Markdown copy of the docs page at `slugs`, or undefined when no page exists there. */
export async function docsPageMarkdown(slugs: ReadonlyArray<string>): Promise<string | undefined> {
	const page = source.getPage([...slugs]);
	return page === undefined ? undefined : docsLlms.page(page);
}

/** One section per docs tab, such as General and each package. */
export function docsSections(): ReadonlyArray<string> {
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
