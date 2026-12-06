import { ImageResponse } from "takumi-js/response";

import type { OgCardData } from "./card";
import { OgCard } from "./card";
import {
	isCanonicalOgRequest,
	OG_CACHE_CONTROL,
	OG_IMAGE_FORMAT,
	OG_IMAGE_HEIGHT,
	OG_IMAGE_WIDTH,
	ogImageUrl,
	parseOgImageSplat,
	resolveRouteOg,
} from "./paths";

import cardCss from "./card.css?raw";

export function renderOgCard(card: OgCardData): ImageResponse {
	return new ImageResponse(<OgCard card={card} />, {
		width: OG_IMAGE_WIDTH,
		height: OG_IMAGE_HEIGHT,
		format: OG_IMAGE_FORMAT,
		css: cardCss,
		headers: {
			// Images change only with a deploy.
			"Cache-Control": OG_CACHE_CONTROL,
		},
	});
}

function ogNotFound(): Response {
	return new Response(undefined, { status: 404 });
}

function serveOgCard(request: Request, card: OgCardData | undefined): Response {
	if (card === undefined || !isCanonicalOgRequest(request, ogImageUrl(card.footerPath))) {
		return ogNotFound();
	}

	return renderOgCard(card);
}

type SiteOgOptions = {
	readonly request: Request;
	readonly splat: string | undefined;
	readonly staticCards: ReadonlyMap<string, OgCardData>;
	readonly blogRoute: string;
	readonly resolveBlogPost: (slug: string) => OgCardData | undefined;
};

export function serveSiteOg(options: SiteOgOptions): Response {
	const { request, splat, staticCards, blogRoute, resolveBlogPost } = options;
	const segments = parseOgImageSplat(splat);

	if (segments === undefined) return ogNotFound();

	const staticCard = resolveRouteOg(staticCards, segments);

	if (staticCard !== undefined) return serveOgCard(request, staticCard);

	const [prefix, slug] = segments;

	if (segments.length === 2 && `/${prefix}` === blogRoute && slug !== undefined) {
		return serveOgCard(request, resolveBlogPost(slug));
	}

	return ogNotFound();
}

type DocsOgOptions = {
	readonly request: Request;
	readonly splat: string | undefined;
	readonly resolveDocsPage: (slugs: ReadonlyArray<string>) => OgCardData | undefined;
};

export function serveDocsOg(options: DocsOgOptions): Response {
	const { request, splat, resolveDocsPage } = options;
	const slugs = parseOgImageSplat(splat);

	if (slugs === undefined) return ogNotFound();

	return serveOgCard(request, resolveDocsPage(slugs));
}
