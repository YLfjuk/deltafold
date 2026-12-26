import {
	configDefaults,
	defaultClientConditions,
	defaultServerConditions,
	defineConfig,
} from "vite-plus";

import baseTsConfig from "../../tsconfig.base.json" with { type: "json" };

const {
	compilerOptions: {
		customConditions,
		customConditions: [devExports],
	},
} = baseTsConfig;

export default defineConfig({
	resolve: {
		conditions: [...customConditions, ...defaultClientConditions],
	},
	// Top-level resolve.conditions does not reach the Vitest server environment.
	ssr: {
		resolve: {
			conditions: [...customConditions, ...defaultServerConditions],
		},
	},
	pack: {
		entry: {
			index: "src/index.ts",
			changelog: "src/changelog.ts",
			npm: "src/npm.ts",
		},
		format: ["esm"],
		platform: "neutral",
		dts: true,
		sourcemap: true,
		exports: {
			devExports,
		},
		publint: {
			strict: true,
		},
		attw: {
			profile: "esm-only",
			level: "error",
		},
	},
	test: {
		include: ["test/**/*.test.ts", "e2e/*.test.ts"],
		// Attest writes these beside a test while it counts instantiations.
		exclude: [...configDefaults.exclude, "**/.attest-*"],
		globalSetup: ["test/setup.ts"],
	},
});
