import type { OgRouteCard } from "@/lib/og";

declare module "@tanstack/react-router" {
	interface StaticDataRouteOption {
		/** Open Graph card metadata for a static page route, served at `/og/<path>/image.webp`. */
		og?: OgRouteCard;
	}
}
