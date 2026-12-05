import { antipattern, correctness, recommended } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";

// Effect correctness and anti-pattern rules that `recommended` enables fail lint. Its other rules
// stay warnings. Unstable Effect modules are allowed per module in tsconfig.effect.json.
const effectErrors = Object.fromEntries(
	[...Object.keys(correctness.rules ?? {}), ...Object.keys(antipattern.rules ?? {})].flatMap(
		(rule) => (recommended.rules?.[rule] === undefined ? [] : [[rule, "error"] as const]),
	),
);

export default defineConfig({
	fmt: {
		useTabs: true,
		tabWidth: 4,
		printWidth: 100,
		semi: true,
		singleQuote: false,
		jsxSingleQuote: false,
		quoteProps: "as-needed",
		bracketSpacing: true,
		trailingComma: "all",
		arrowParens: "always",
		endOfLine: "lf",
		sortImports: {
			ignoreCase: true,
			newlinesBetween: true,
			sortSideEffects: false,
			partitionByComment: false,
			partitionByNewline: false,
			order: "asc",
			customGroups: [
				{
					groupName: "react",
					elementNamePattern: ["react", "react-**"],
				},
				{
					groupName: "scope",
					elementNamePattern: ["deltafold", "deltafold/**", "@deltafold/**"],
				},
			],
			internalPattern: ["@/"],
			groups: [
				"side_effect",
				"builtin",
				"external",
				"react",
				"scope",
				{
					newlinesBetween: false,
				},
				["internal", "subpath"],
				{
					newlinesBetween: false,
				},
				["parent", "sibling", "index"],
				["style", "side_effect_style"],
				"unknown",
			],
		},
		sortPackageJson: {
			sortScripts: false,
		},
		ignorePatterns: [
			"**/routeTree.gen.ts",
			"**/*.gen.d.ts",
			"**/CHANGELOG.md",
			".agents/skills/**",
			".claude/**",
			"pnpm-lock.yaml",
			"skills-lock.json",
		],
	},
	lint: {
		extends: [recommended],
		plugins: ["typescript", "unicorn", "oxc", "import", "vitest"],
		categories: {
			correctness: "error",
			suspicious: "error",
		},
		rules: {
			...effectErrors,
			// Effect data types use `_tag` as their discriminant.
			"no-underscore-dangle": ["error", { allow: ["_tag"] }],
			"typescript/consistent-type-imports": ["error", { fixStyle: "separate-type-imports" }],
			"import/consistent-type-specifier-style": ["error", "prefer-top-level"],
			"import/no-default-export": "error",
			// @effect/vitest adds Effect-aware test blocks.
			"vitest/no-standalone-expect": [
				"error",
				{
					additionalTestBlockFunctions: [
						"it.effect",
						"it.live",
						"it.scoped",
						"it.scopedLive",
						"it.flakyTest",
						"it.layer",
						"it.prop",
					],
				},
			],
		},
		overrides: [
			{
				files: ["*.config.*", "**/*.config.*"],
				rules: {
					"import/no-default-export": "off",
				},
			},
			{
				files: ["apps/web/**/*.{ts,tsx}"],
				plugins: ["react"],
				jsPlugins: ["@shadcn/lint"],
				rules: {
					// TanStack Router names catch-all route params `_splat`.
					"no-underscore-dangle": ["error", { allow: ["_tag", "_splat"] }],
					// React 19 compiles JSX without React in scope.
					"react/react-in-jsx-scope": "off",
					"react/jsx-curly-brace-presence": [
						"error",
						{ props: "always", children: "never" },
					],
					"react/no-array-index-key": "error",
					"react/rules-of-hooks": "error",
					"shadcn/no-arbitrary-values": "error",
					"shadcn/no-inline-styles": "error",
					"shadcn/no-raw-colors": "error",
					"shadcn/no-unknown-classes": "error",
					"shadcn/require-static-classes": "error",
				},
			},
			{
				// shadcn CLI output stays close to stock so it can be regenerated.
				files: ["apps/web/src/ui/**"],
				plugins: ["react"],
				rules: {
					"shadcn/no-arbitrary-values": "off",
					"react/jsx-curly-brace-presence": "off",
					"import/consistent-type-specifier-style": "off",
				},
			},
		],
		settings: {
			shadcn: {
				// Fumadocs color tokens, such as `bg-fd-primary`, count as theme colors.
				themeImports: ["^fumadocs-ui/css/"],
			},
		},
		options: {
			typeAware: true,
			typeCheck: true,
		},
	},
});
