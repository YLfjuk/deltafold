type Node = {
	readonly type: string;
	readonly depth?: number;
	children?: Node[];
};

type File = {
	readonly data: object;
};

/**
 * Removes top-level `#` headings from pages that set a frontmatter title. Docs pages render
 * that title themselves, so an included file's own title, such as the `# deltafold` heading
 * of a package `CHANGELOG.md`, would repeat it.
 */
export function remarkDropTitle() {
	return (tree: Node, file: File) => {
		if (hasTitle(file.data)) dropTitles(tree);
	};
}

/** `<include>` inlines a file as a nested root, so its headings sit one level down. */
function dropTitles(root: Node) {
	root.children = root.children?.filter((node) => node.type !== "heading" || node.depth !== 1);
	for (const node of root.children ?? []) {
		if (node.type === "root") dropTitles(node);
	}
}

function hasTitle(data: object): boolean {
	if (!("frontmatter" in data)) return false;
	const { frontmatter } = data;
	return typeof frontmatter === "object" && frontmatter !== null && "title" in frontmatter;
}
