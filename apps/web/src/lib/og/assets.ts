import { hingePaths } from "@/design/hinge-mark";
import { wordmarkPaths } from "@/design/wordmark-paths";

function toSvgDataUri(svg: string): string {
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const hingeFacetsSvg = [
	`<path d="${hingePaths.upper}" fill="#F97316" />`,
	`<path d="${hingePaths.lower}" fill="#6366F1" />`,
	`<path d="${hingePaths.output}" fill="#FBBF24" />`,
].join("");

/** Official deltafold Lap Hinge lockup (mark + Space Grotesk wordmark) for dark OG surfaces. */
export const logoDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 64" width="256" height="64" fill="none">${hingeFacetsSvg}<path d="${wordmarkPaths.delta}" fill="#F8FAFC" fill-opacity="0.9" /><path d="${wordmarkPaths.fold}" fill="#F8FAFC" /></svg>`,
);

/** Standalone Lap Hinge mark for compact footer and connector badges. */
export const markDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">${hingeFacetsSvg}</svg>`,
);

/** Dashed orange input ray leading into the Lap Hinge mark on the upgrade card. */
export const routeInputDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 12" width="44" height="12" fill="none"><line x1="0" y1="6" x2="44" y2="6" stroke="#F97316" stroke-opacity="0.7" stroke-width="2" stroke-dasharray="5 5" /></svg>`,
);

/** Solid amber output arrow exiting the Lap Hinge mark on the upgrade card. */
export const routeOutputDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 16" width="48" height="16" fill="none"><line x1="0" y1="8" x2="42" y2="8" stroke="#FBBF24" stroke-width="2.5" /><path d="M36 3L43 8L36 13" stroke="#FBBF24" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
);

/**
 * Full-bleed Lap Hinge architectural backdrop: diagonal fold crease, converging dashed upper
 * and lower rays, solid amber output ray, and a muted fold emblem on the right margin.
 */
export const backdropDataUri = toSvgDataUri(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" fill="none"><line x1="940" y1="0" x2="720" y2="630" stroke="#F8FAFC" stroke-opacity="0.06" stroke-width="1.5" /><line x1="0" y1="110" x2="830" y2="315" stroke="#F97316" stroke-opacity="0.14" stroke-width="2" stroke-dasharray="10 10" /><line x1="0" y1="520" x2="830" y2="315" stroke="#6366F1" stroke-opacity="0.18" stroke-width="2" stroke-dasharray="10 10" /><line x1="830" y1="315" x2="1200" y2="315" stroke="#FBBF24" stroke-opacity="0.2" stroke-width="2.5" /><circle cx="830" cy="315" r="5" fill="#FBBF24" fill-opacity="0.7" /><circle cx="830" cy="315" r="14" stroke="#FBBF24" stroke-opacity="0.22" stroke-width="1.5" /><g transform="translate(918, 171) scale(4.5)" opacity="0.09">${hingeFacetsSvg}</g></svg>`,
);
