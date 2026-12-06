import { newestRelease } from "./versions";

// Only the keys are read, so no snapshot is loaded.
const snapshotMetaPaths = Object.keys(import.meta.glob("/content/snapshots/*/*/meta.json"));

/**
 * The newest version of a package with committed snapshot docs, or undefined before its
 * first release. `pkg` is the package's folder under `content/docs/packages/`.
 */
export function latestSnapshot(
	pkg: string,
	metaPaths: ReadonlyArray<string> = snapshotMetaPaths,
): string | undefined {
	return newestRelease(
		metaPaths.flatMap((path) => {
			const [, , , folder, version] = path.split("/");
			return folder === pkg && version !== undefined ? [version] : [];
		}),
	);
}
