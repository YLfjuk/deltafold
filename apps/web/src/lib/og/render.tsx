import { ImageResponse } from "takumi-js/response";

import type { OgCardData } from "./card";
import { OgCard } from "./card";
import { OG_CACHE_CONTROL } from "./resolve";

import cardCss from "./card.css?raw";

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;

export function renderOgCard(card: OgCardData): ImageResponse {
	return new ImageResponse(<OgCard card={card} />, {
		width: OG_WIDTH,
		height: OG_HEIGHT,
		format: "webp",
		css: cardCss,
		headers: {
			// Images change only with a deploy.
			"Cache-Control": OG_CACHE_CONTROL,
		},
	});
}

export function ogNotFound(): Response {
	return new Response(undefined, { status: 404 });
}
