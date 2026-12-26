import type { TypeScript } from "@deltafold/typescript";
import * as GenConfig from "../../configs/gen.ts";
import { ReleaseSource } from "../workspace/index.ts";

export type RegisteredPackage = {
	readonly name: string;
	/** Root-relative. The root package is `"."`. */
	readonly directory: string;
	/** Root-relative. The default is `.deltafold/versions` inside `directory`. */
	readonly versions?: string;
};

/** What a module's directory says about its future. */
export type Area = "pending" | "draft" | "history" | "module";

const unique = (workspace: TypeScript.Workspace, directories: ReadonlyArray<string>) => [
	...new Map(
		directories.map((directory) => [
			workspace.canonical(workspace.absolute(directory)),
			directory,
		]),
	).values(),
];

export const makeAreas = (
	workspace: TypeScript.Workspace,
	packages: ReadonlyArray<RegisteredPackage>,
) => {
	const homes = ["", ...packages.map(({ directory }) => directory)];
	const inside = (name: string) =>
		unique(
			workspace,
			homes.map((home) => ReleaseSource.join(home, ".deltafold", name)),
		);
	const versionsOf = ({ directory, versions }: RegisteredPackage) =>
		ReleaseSource.join(versions ?? ReleaseSource.join(directory, GenConfig.versionsDirectory));
	const directories = {
		pending: inside("changes"),
		draft: inside("drafts"),
		history: unique(workspace, packages.map(versionsOf)),
	};
	const contains = (directory: string, path: string) =>
		workspace
			.canonical(workspace.absolute(path))
			.startsWith(`${workspace.canonical(workspace.absolute(directory))}/`);

	return {
		directories,
		versionsOf,
		areaOf: (path: string): Area => {
			for (const area of ["pending", "draft", "history"] as const) {
				if (directories[area].some((directory) => contains(directory, path))) return area;
			}

			return "module";
		},
	};
};

export type Areas = ReturnType<typeof makeAreas>;
