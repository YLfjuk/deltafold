import type { OgRouteCard } from "@/lib/og";

declare module "@tanstack/react-router" {
	interface StaticDataRouteOption {
		og?: OgRouteCard;
	}
}
