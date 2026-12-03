import type { RegisteredRouter } from "@tanstack/react-router";

type FileRouteTypes = RegisteredRouter["routeTree"]["types"]["fileRouteTypes"];

/** A path a link can point to, such as `/blog`. */
export type RoutePath = FileRouteTypes["to"];

type SplatBaseOf<T> = T extends `${infer Base}/$` ? Base : never;

/** The base of a splat route, such as `/docs` for `/docs/$`. */
export type SplatRouteBase = SplatBaseOf<FileRouteTypes["fullPaths"]>;
