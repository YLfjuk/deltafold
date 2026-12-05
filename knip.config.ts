import type { KnipConfig } from "knip";

const packed = {
	// `vp pack` runs publint and attw from the package's own dependencies.
	ignoreDependencies: ["@arethetypeswrong/core", "publint"],
};

export default {
	// The Effect language service plugin in tsconfig.effect.json comes from @effect/tsgo.
	ignoreDependencies: ["@effect/language-service"],
	workspaces: {
		".": {},
		"apps/web": {
			// The shadcn CLI imports `cn` from here in the components it adds.
			entry: ["src/ui/lib/utils.ts"],
			// Evaluating vite.config.ts starts the Varlock plugin, which needs the `varlock`
			// binary of this package. The file is still read for its imports.
			vite: { config: [] },
			vitest: { config: [] },
		},
		"packages/*": packed,
		"packages/release": {
			...packed,
			// The end-to-end tests copy this workspace and release it.
			ignore: ["e2e/__fixtures__/**"],
		},
		"tools/api-reference": {
			// Tests convert these packages with TypeDoc rather than import them.
			ignore: ["test/__fixtures__/**"],
		},
	},
} satisfies KnipConfig;
