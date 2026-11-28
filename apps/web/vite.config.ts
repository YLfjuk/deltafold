import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { defaultClientConditions, defaultServerConditions, defineConfig } from "vite-plus";

import baseTsConfig from "../../tsconfig.base.json" with { type: "json" };

const {
	compilerOptions: { customConditions },
} = baseTsConfig;

export default defineConfig(({ mode }) => ({
	resolve: {
		tsconfigPaths: true,
		conditions: [...customConditions, ...defaultClientConditions],
		alias: {
			tslib: "tslib/tslib.es6.js",
		},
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
					devtools(),
					fumadocsMdx(),
					tailwindcss(),
					tanstackStart({
						prerender: {
							enabled: true,
							crawlLinks: true,
							// The server renders Markdown copies on request. Prerendering them fails because a
							// page and its child would need the same output path as both a file and a folder.
							filter: (page) => !page.path.startsWith("/llms.mdx"),
						},
					}),
					react(),
					nitro({
						preset: "vercel",
					}),
				],
	test: {
		include: ["test/**/*.test.ts"],
	},
}));
