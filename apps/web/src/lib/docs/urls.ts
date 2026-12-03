import { createGetUrl } from "fumadocs-core/source";

import type { SplatRouteBase } from "@/lib/router";

export const docsRoute = "/docs" satisfies SplatRouteBase;
export const docsImageRoute = "/og/docs" satisfies SplatRouteBase;

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
	const segments = [...page.slugs, "image.webp"];

	return { segments, url: getImageUrl(segments, page.locale) };
}
