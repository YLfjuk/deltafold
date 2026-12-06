import { readdirSync } from "node:fs";

import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { varlockVitePlugin } from "@varlock/vite-integration";
import react from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { defaultClientConditions, defaultServerConditions, defineConfig } from "vite-plus";

import baseTsConfig from "../../tsconfig.base.json" with { type: "json" };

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
	return path.startsWith("/llms") || path === "/upgrade" || /\.(md|txt|xml)$/.test(path);
}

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
							// Links to a heading would write the same page again.
							filter: ({ path }) => !path.includes("#") && !isServerRendered(path),
						},
					}),
					react(),
					nitro({
						preset: "vercel",
					}),
				],
	test: {
		include: ["test/**/*.test.ts"],
		css: {
			include: [/card\.css/],
		},
	},
}));
