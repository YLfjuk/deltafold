import type * as PageTree from "fumadocs-core/page-tree";

import { siteConfig } from "@/configs/site";
import { docsLlms, source } from "./source";

type Version = {
	readonly pkg: string;
	readonly folder: PageTree.Folder;
	/** The URL of the version's overview page. */
	readonly url: string;
};

/**
 * `/llms.txt`: one section per docs tab, such as General and each package. Package versions
 * link to their own `llms.txt` instead of listing every page.
 */
export function llmsIndex(): string {
	const sections = rootFolders(source.getPageTree().children).flatMap((folder) => [
		`## ${nameOf(folder)}`,
		"",
		...entries(folder),
		"",
	]);

	return [
		`# ${siteConfig.name}`,
		"",
		`> ${siteConfig.description}`,
		"",
		...sections,
		"## Optional",
		"",
		"- [All docs](/llms-full.txt): Every page of every version in one file.",
		"",
	].join("\n");
}

/**
 * Serves `<version>/llms.txt`, `<version>/llms-full.txt`, and `<page>.md` for paths under
 * `/docs`. Returns undefined for other paths.
 */
export async function serveDocsFile(pathname: string): Promise<Response | undefined> {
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
