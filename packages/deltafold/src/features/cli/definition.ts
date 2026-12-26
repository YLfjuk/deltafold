import type { Changelog } from "../documents/index.ts";
import type { Handler, Observer } from "../execution/index.ts";
import type { Package } from "../package.ts";
import type { Release } from "../release.ts";

/** Handler types are erased; `Command.make` carries them. */
export type Definition = {
	readonly name: string;
	readonly description: string;
	readonly package: Package;
	readonly changelog: Changelog.Changelog<any, any, any>;
	readonly releases: (() => ReadonlyArray<Release<any>>) | undefined;
	readonly handlers: (() => Promise<ReadonlyArray<Handler.Any>>) | undefined;
	readonly observers: (() => Promise<ReadonlyArray<Observer.Any>>) | undefined;
};
