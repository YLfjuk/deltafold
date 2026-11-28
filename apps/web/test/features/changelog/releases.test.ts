import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { parseChangelog } from "@/features/changelog/parse";
import { collectReleases, packageChangelogUrl, releaseDates } from "@/features/changelog/releases";

const changelog = `# @acme/widgets

## 2.0.0

### Major Changes

- 7cff57a: Rename the timeout option.
- Updated dependencies [7cff57a]
  - @acme/core@1.1.0

## 1.0.0

### Patch Changes

- 281c269: Add the first API.
`;

describe("parseChangelog", () => {
	it("splits releases and drops changeset IDs", () => {
		expect(parseChangelog(changelog)).toEqual([
			{
				name: "@acme/widgets",
				version: "2.0.0",
				content: [
					"### Major Changes",
					"",
					"- Rename the timeout option.",
					"- Updated dependencies [7cff57a]",
					"  - @acme/core@1.1.0",
				].join("\n"),
			},
			{
				name: "@acme/widgets",
				version: "1.0.0",
				content: "### Patch Changes\n\n- Add the first API.",
			},
		]);
	});

	it("rejects a changelog without a package title", () => {
		expect(() => parseChangelog("## 1.0.0\n")).toThrow("# <package>");
	});
});

describe("collectReleases", () => {
	it("dates releases and orders them newest first", () => {
		const releases = collectReleases([changelog], {
			"@acme/widgets@1.0.0": "2026-01-01",
			"@acme/widgets@2.0.0": "2026-02-01",
		});

		expect(releases.map((release) => [release.id, release.date])).toEqual([
			["@acme/widgets@2.0.0", "2026-02-01"],
			["@acme/widgets@1.0.0", "2026-01-01"],
		]);
	});

	it("names the release that has no date", () => {
		expect(() => collectReleases([changelog], {})).toThrow("@acme/widgets@2.0.0");
	});

	it("has a date for every release in the workspace changelogs", () => {
		const packages = fileURLToPath(new URL("../../../../../packages/", import.meta.url));
		const changelogs = readdirSync(packages, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.flatMap((entry) => {
				try {
					return [readFileSync(`${packages}${entry.name}/CHANGELOG.md`, "utf8")];
				} catch {
					return [];
				}
			});

		expect(changelogs.length).toBeGreaterThan(0);
		expect(() => collectReleases(changelogs, releaseDates)).not.toThrow();
	});
});

describe("packageChangelogUrl", () => {
	it("links to the version heading on the package's changelog page", () => {
		expect(
			packageChangelogUrl({ name: "@deltafold/release", version: "0.0.1", content: "" }),
		).toBe("/docs/packages/release/changelog#001");
		expect(packageChangelogUrl({ name: "deltafold", version: "0.2.2", content: "" })).toBe(
			"/docs/packages/deltafold/changelog#022",
		);
	});
});
