import { readdirSync } from "node:fs";

import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { varlockVitePlugin } from "@varlock/vite-integration";
import react from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { ENV } from "varlock/env";
import { defaultClientConditions, defaultServerConditions, defineConfig } from "vite-plus";

import baseTsConfig from "../../tsconfig.base.json" with { type: "json" };
import { markdownAccept } from "./src/core/accept";

const {
	compilerOptions: { customConditions },
} = baseTsConfig;

/**
 * Paths the server renders on request. The prerenderer fetches every path with a trailing
 * slash, which file routes such as `/llms.txt`, `/blog/rss.xml`, and the `.md` copies of
 * docs pages do not match. Markdown copies under `/llms.mdx` would also need one output path
 * as both a file and a folder. `/upgrade` renders the versions in its query string.
 */
function isServerRendered(path: string): boolean {
	return isFileCopy(path) || path === "/upgrade";
}

/** Text and feed files, and the Markdown copies of pages. */
function isFileCopy(path: string): boolean {
	return path.startsWith("/llms") || /\.(md|txt|xml)$/.test(path);
}

/**
 * Vercel serves prerendered pages as static files, so it sends a request that accepts
 * Markdown to the server function before the files are checked. The server answers it with
 * the page's Markdown copy.
 */
function markdownRoute(src: string) {
	return {
		src,
		methods: ["GET", "HEAD"],
		has: [{ type: "header" as const, key: "accept", value: { re: markdownAccept } }],
		dest: "/__server",
		// Header routes after this one do not run for it.
		headers: { Vary: "Accept" },
	};
}

const markdownRoutes = [
	markdownRoute("^/$"),
	// Every docs page except the `.md` and `.txt` files under `/docs`, with or without a
	// trailing slash.
	markdownRoute(String.raw`^/docs(/(?!.*\.(?:md|txt)/*$).*)?$`),
];

/**
 * The `next` docs of each package. Only the version picker, which renders in the browser,
 * links to them, so the crawler needs them as starting points.
 */
const nextDocs = readdirSync(new URL("content/docs/packages/", import.meta.url), {
	withFileTypes: true,
}).flatMap((entry) =>
	entry.isDirectory() ? [{ path: `/docs/packages/${entry.name}/versions/next` }] : [],
);

export default defineConfig(({ mode }) => ({
	resolve: {
		tsconfigPaths: true,
		conditions: [...customConditions, ...defaultClientConditions],
	},
	ssr: {
		resolve: {
			conditions: [...customConditions, ...defaultServerConditions],
		},
	},
	// Tests import plain modules. The app plugins would wrap them in a TanStack Start and Nitro build.
	plugins:
		mode === "test"
			? []
			: [
					// The server runs without `varlock run`, so it reads the env resolved at build time.
					varlockVitePlugin({ ssrInjectMode: "resolved-env" }),
					devtools(),
					fumadocsMdx(),
					tailwindcss(),
					tanstackStart({
						pages: [{ path: "/" }, ...nextDocs],
						prerender: {
							enabled: true,
							// Crawling from `/` reaches every page, docs version, and blog post.
							crawlLinks: true,
							// Links to a heading would write the same page again. The sitemap lists every
							// page the crawler finds, so the filter also keeps those links, file copies,
							// query variants, and trailing-slash duplicates out of it.
							filter: (page) => {
								const { path } = page;
								const isVariant = path.includes("#") || path.includes("?");
								const isDuplicate = path.length > 1 && path.endsWith("/");

								if (isVariant || isDuplicate || isFileCopy(path)) {
									page.sitemap = { ...page.sitemap, exclude: true };
								}

								return !isVariant && !isServerRendered(path);
							},
						},
						sitemap: { host: ENV.VITE_SITE_URL },
					}),
					react(),
					nitro({
						preset: "vercel",
						// The Markdown routes send the same URLs a different body.
						routeRules: {
							"/": { headers: { Vary: "Accept" } },
							"/docs/**": { headers: { Vary: "Accept" } },
						},
						vercel: { config: { version: 3, routes: markdownRoutes } },
					}),
				],
	test: {
		include: ["test/**/*.test.{ts,tsx}"],
		pool: "threads",
		css: {
			include: [/card\.css/],
		},
	},
}));
