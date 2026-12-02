import { defineConfig } from "vite-plus";

export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		// Setup runs TypeDoc over every workspace package; the tests reuse its conversions.
		hookTimeout: 60_000,
	},
});
