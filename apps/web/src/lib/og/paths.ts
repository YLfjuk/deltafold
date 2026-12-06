import type { OgCardData, OgRouteCard } from "./card";

declare module "@tanstack/react-router" {
	interface StaticDataRouteOption {
		/** Open Graph card metadata for a static page route, served at `/og/<path>/image.webp`. */
		og?: OgRouteCard;
	}
}

const OG_IMAGE_FILENAME = "image.webp";
export const OG_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400";

/** Canonical `/og/.../image.webp` path for any route path such as `/` or `/blog/post`. */
export function ogImageUrl(path: string): string {
	const normalized = path.replace(/^\/+|\/+$/g, "");

	return normalized.length === 0
		? `/og/${OG_IMAGE_FILENAME}`
		: `/og/${normalized}/${OG_IMAGE_FILENAME}`;
}

/**
 * Parses an `/og/*` splat strictly so empty segments (`//` or leading/trailing `/`) and
 * non-canonical filenames return `undefined` instead of triggering extra renders.
 * Returns the route segments before `image.webp` (empty array for `/og/image.webp`).
 */
export function parseOgImageSplat(splat: string | undefined): ReadonlyArray<string> | undefined {
	if (splat === undefined || splat.length === 0) return undefined;

	const segments = splat.split("/");

	if (segments.some((segment) => segment.length === 0)) return undefined;

	if (segments.at(-1) !== OG_IMAGE_FILENAME) return undefined;

	return segments.slice(0, -1);
}

type RouteWithStaticOg = {
	readonly options?: {
		readonly staticData?: {
			readonly og?: OgRouteCard;
		};
	};
};

function isRouteWithStaticOg(value: unknown): value is RouteWithStaticOg {
	return typeof value === "object" && value !== null && "options" in value;
}

/**
 * Indexes static routes that declare `staticData.og` by their normalized path.
 * Parameterized route keys (`$slug`, `$`) are skipped.
 */
export function indexRouteOg(routesByPath: object): ReadonlyMap<string, OgCardData> {
	const cards = new Map<string, OgCardData>();

	for (const [path, route] of Object.entries(routesByPath)) {
		if (path.includes("$") || !isRouteWithStaticOg(route)) continue;

		const card = route.options?.staticData?.og;

		if (card === undefined) continue;

		const normalized = path === "/" ? "/" : path.replace(/\/+$/, "");
		cards.set(normalized, { ...card, footerPath: normalized });
	}

	return cards;
}

/** Looks up a static route's OG card by its parsed `/og/*` path segments. */
export function resolveRouteOg(
	cardsByPath: ReadonlyMap<string, OgCardData>,
	segments: ReadonlyArray<string>,
): OgCardData | undefined {
	const targetPath = segments.length === 0 ? "/" : `/${segments.join("/")}`;

	return cardsByPath.get(targetPath);
}
