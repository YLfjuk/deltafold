/**
 * deltafold's own version history. `deltafold self` plans migrations between deltafold
 * versions with it.
 *
 * @packageDocumentation
 */

import * as PackageConfig from "./configs/package.ts";
import * as Package from "./features/package.ts";
import { History } from "./features/planning/index.ts";
import * as Version from "./foundation/version.ts";

// `0.0.0` stands in until deltafold versions its own releases. Each release then adds its
// version and migrations here.
/** @since @next */
export const deltafold = Package.make(PackageConfig.name, {
	history: History.make({
		versions: [Version.make("0.0.0", { changes: [] })],
		migrations: [],
	}),
});
