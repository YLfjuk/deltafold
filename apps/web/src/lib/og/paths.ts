import type { OgCardData, OgRouteCard } from "./card";

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const OG_IMAGE_FORMAT = "webp";
export const OG_IMAGE_CONTENT_TYPE = "image/webp";
const OG_IMAGE_FILENAME = `image.${OG_IMAGE_FORMAT}`;
export const OG_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400";

export function ogImageUrl(path: string): string {
	const normalized = path.replace(/^\/+|\/+$/g, "");

	return normalized.length === 0
		? `/og/${OG_IMAGE_FILENAME}`
		: `/og/${normalized}/${OG_IMAGE_FILENAME}`;
}

/**
 * Splits a decoded splat strictly, rejecting empty segments and non-canonical filenames.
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

/** Skips parameterized route keys (`$slug`, `$`) and normalizes trailing slashes to match `ogImageUrl`. */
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

export function resolveRouteOg(
	cardsByPath: ReadonlyMap<string, OgCardData>,
	segments: ReadonlyArray<string>,
): OgCardData | undefined {
	const targetPath = segments.length === 0 ? "/" : `/${segments.join("/")}`;

	return cardsByPath.get(targetPath);
}

/**
 * Compares the raw request URL (not TanStack's decoded splat) against the canonical image path,
 * so query strings, trailing slashes, and percent-encoded variants cannot create extra CDN cache keys.
 */
export function isCanonicalOgRequest(request: Request, canonicalPath: string): boolean {
	const url = new URL(request.url);

	return url.search.length === 0 && url.pathname === canonicalPath;
}
