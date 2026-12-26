import { attest } from "@ark/attest";
import { describe, expect, it } from "@effect/vitest";

import type { DependencyMetadata, ReleaseChange } from "@deltafold/release";
import { Change, Definitions, Release, Version } from "deltafold";

const version = Version.make("1.0.1", { changes: [] });
const ProjectChange = Change.define<ReleaseChange.Metadata>();
const ProjectRelease = Release.define<DependencyMetadata>();

// A count covers the whole test body, so other assertions would add to it.
describe("type instantiations", () => {
	it("stay near the baseline for a defined release", () => {
		expect.assertions(0);
		ProjectRelease.make(version, {
			dependencies: [{ dependency: "@acme/core", kind: "prod", version: "1.1.0" }],
		});
		attest.instantiations([36, "instantiations"]);
	});

	it("stay near the baseline for Definitions.make", () => {
		expect.assertions(0);
		Definitions.make({ change: ProjectChange, release: ProjectRelease });
		attest.instantiations([169, "instantiations"]);
	});
});
