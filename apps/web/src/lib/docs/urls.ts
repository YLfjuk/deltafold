import { ogImageUrl } from "@/lib/og";
import type { SplatRouteBase } from "@/lib/router";

export const docsRoute = "/docs" satisfies SplatRouteBase;

export function getPageImageUrl(page: { url: string }) {
	return { url: ogImageUrl(page.url) };
}
