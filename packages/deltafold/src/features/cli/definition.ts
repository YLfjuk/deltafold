import type { Release } from "../../foundation/version.ts";
import type { Changelog } from "../documents/index.ts";
import type { Handler, Observer } from "../execution/index.ts";
import type { Package } from "../package.ts";

/** Handler types are erased; `Command.make` carries them. */
export type Definition = {
	readonly name: string;
	readonly description: string;
	readonly package: Package;
	readonly changelog: Changelog.Changelog<any>;
	readonly releases: (() => ReadonlyArray<Release<any>>) | undefined;
	readonly handlers: (() => Promise<ReadonlyArray<Handler.Any>>) | undefined;
	readonly observers: (() => Promise<ReadonlyArray<Observer.Any>>) | undefined;
};
