export type PackageRelease = {
	readonly name: string;
	readonly version: string;
	/** The Markdown under the version heading. */
	readonly content: string;
};

const versionHeading = /^## (\S+)\s*$/;

/**
 * Splits a Changesets `CHANGELOG.md` into one release per `## <version>` section. The
 * package name comes from the `# <name>` title. Changeset IDs before each entry are removed.
 *
 * @throws Error when the file has no `# <name>` title.
 */
export function parseChangelog(markdown: string): PackageRelease[] {
	const lines = markdown.split(/\r?\n/);
	const name = lines
		.find((line) => line.startsWith("# "))
		?.slice(2)
		.trim();

	if (name === undefined || name === "") {
		throw new Error("A changelog must start with a `# <package>` title.");
	}

	const releases: PackageRelease[] = [];
	let current: { version: string; lines: string[] } | undefined;

	const flush = () => {
		if (current === undefined) return;

		releases.push({ name, version: current.version, content: tidy(current.lines) });
	};

	for (const line of lines) {
		const heading = versionHeading.exec(line);

		if (heading) {
			flush();
			current = { version: heading[1] ?? "", lines: [] };
		} else if (current !== undefined) {
			current.lines.push(line);
		}
	}

	flush();

	return releases;
}

function tidy(lines: ReadonlyArray<string>): string {
	return (
		lines
			// "- 7cff57a: Keep a package's name…" becomes "- Keep a package's name…".
			.map((line) => line.replace(/^(\s*- )[0-9a-f]{7,40}: /, "$1"))
			.join("\n")
			.trim()
	);
}
