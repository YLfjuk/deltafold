import { Changelog } from "deltafold/changelog";

export const log = Changelog.make();
export const dated = Changelog.make<{ readonly date: string }>({ other: false });
export const api = Changelog.section("api", {
	title: "API",
	select: (change) => change.metadata.area === "api",
});
