import type { StaticSource } from "fumadocs-core/source";

/**
 * Moves files read from `content/snapshots/<pkg>/<version>/` to
 * `packages/<pkg>/versions/<version>/`, beside the live `next` track in `content/docs`.
 *
 * @throws Error when a file sits outside a `<pkg>/<version>/` folder.
 */
export function mountSnapshots<S extends StaticSource>(source: S): S {
	return {
		...source,
		files: source.files.map((file) => ({ ...file, path: snapshotPath(file.path) })),
	};
}

function snapshotPath(path: string): string {
	const [pkg, version, ...rest] = path.split("/");

	if (pkg === undefined || version === undefined || rest.length === 0) {
		throw new Error(`Snapshot file "${path}" must sit under <pkg>/<version>/.`);
	}

	return ["packages", pkg, "versions", version, ...rest].join("/");
}
