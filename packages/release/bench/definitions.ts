import { bench } from "@ark/attest";

import { ReleaseChange } from "@deltafold/release";
import type { DependencyMetadata } from "@deltafold/release";
import { Definitions, Release, Version } from "deltafold";

const version = Version.make("1.0.1", { changes: [] });
const ProjectChange = ReleaseChange.define();
const ProjectRelease = Release.define<DependencyMetadata>();

bench("defined release", () =>
	ProjectRelease.make(version, {
		dependencies: [{ dependency: "@acme/core", kind: "prod", version: "1.1.0" }],
	})).types([23, "instantiations"]);

bench("Definitions.make", () =>
	Definitions.make({ change: ProjectChange, release: ProjectRelease })).types([
	115,
	"instantiations",
]);
