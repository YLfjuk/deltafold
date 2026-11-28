import { defineConfig } from "vite-plus";

export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		// The generation tests run TypeDoc and TypeScript over every workspace package.
		testTimeout: 120_000,
		hookTimeout: 120_000,
	},
});
