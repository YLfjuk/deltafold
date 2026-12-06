import { hingePaths } from "@/design/hinge-mark";
import { wordmarkPaths } from "@/design/wordmark-paths";

/** Mirrors the dark-theme Lap Hinge tokens in `styles/app.css`, since Takumi does not read the page stylesheet. */
const foldColors = {
	upper: "#F97316",
	lower: "#6366F1",
	output: "#FBBF24",
	ink: "#F8FAFC",
} as const;

function toSvgDataUri(svg: string): string {
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const hingeFacetsSvg = [
	`<path d="${hingePaths.upper}" fill="${foldColors.upper}" />`,
	`<path d="${hingePaths.lower}" fill="${foldColors.lower}" />`,
	`<path d="${hingePaths.output}" fill="${foldColors.output}" />`,
].join("");

export const logoDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 64" width="256" height="64" fill="none">${hingeFacetsSvg}<path d="${wordmarkPaths.delta}" fill="${foldColors.ink}" fill-opacity="0.9" /><path d="${wordmarkPaths.fold}" fill="${foldColors.ink}" /></svg>`,
);

export const markDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">${hingeFacetsSvg}</svg>`,
);

export const routeInputDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 12" width="44" height="12" fill="none"><line x1="0" y1="6" x2="44" y2="6" stroke="${foldColors.upper}" stroke-opacity="0.7" stroke-width="2" stroke-dasharray="5 5" /></svg>`,
);

export const routeOutputDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 16" width="48" height="16" fill="none"><line x1="0" y1="8" x2="42" y2="8" stroke="${foldColors.output}" stroke-width="2.5" /><path d="M36 3L43 8L36 13" stroke="${foldColors.output}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
);

export const backdropDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" fill="none"><line x1="940" y1="0" x2="720" y2="630" stroke="${foldColors.ink}" stroke-opacity="0.06" stroke-width="1.5" /><line x1="0" y1="110" x2="830" y2="315" stroke="${foldColors.upper}" stroke-opacity="0.14" stroke-width="2" stroke-dasharray="10 10" /><line x1="0" y1="520" x2="830" y2="315" stroke="${foldColors.lower}" stroke-opacity="0.18" stroke-width="2" stroke-dasharray="10 10" /><line x1="830" y1="315" x2="1200" y2="315" stroke="${foldColors.output}" stroke-opacity="0.2" stroke-width="2.5" /><circle cx="830" cy="315" r="5" fill="${foldColors.output}" fill-opacity="0.7" /><circle cx="830" cy="315" r="14" stroke="${foldColors.output}" stroke-opacity="0.22" stroke-width="1.5" /><g transform="translate(918, 171) scale(4.5)" opacity="0.09">${hingeFacetsSvg}</g></svg>`,
);
