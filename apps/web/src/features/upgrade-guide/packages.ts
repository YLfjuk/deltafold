import type { Package } from "deltafold";
import { deltafold } from "deltafold/delta";
import { widgets } from "./example";

export type GuidePackage = {
	/** The `package` value in URLs and API calls. */
	readonly id: string;
	readonly package: Package.Package;
	/** A made-up package that demonstrates the calculator, not a real history. */
	readonly example: boolean;
	/** The command that prints the same guide, for packages that ship one. */
	readonly command?: (from: string, to: string) => string;
};

/** Every documented package that exports a history, then the example. */
export const guidePackages: ReadonlyArray<GuidePackage> = [
	{
		id: "deltafold",
		package: deltafold,
		example: false,
		command: (from, to) => `npx @deltafold/cli self guide --from ${from} --to ${to}`,
	},
	{ id: "example", package: widgets, example: true },
];

export function findGuidePackage(id: string): GuidePackage | undefined {
	return guidePackages.find((entry) => entry.id === id);
}

/** Version identifiers in declaration order. */
export function versionsOf(entry: GuidePackage): ReadonlyArray<string> {
	return entry.package.history.versions.map((version) => version.id);
}
