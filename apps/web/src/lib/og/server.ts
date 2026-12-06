/** Server-only OG rendering and request handlers (keeps Takumi and SVG assets out of client chunks). */
export { indexRouteOg, OG_CACHE_CONTROL, parseOgImageSplat, resolveRouteOg } from "./paths";
export { renderOgCard, serveDocsOg, serveSiteOg } from "./render";
