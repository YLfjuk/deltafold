import { recommended } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";

const exported = (declaration: string) => ({
	selector: `:matches(ExportNamedDeclaration, ExportDefaultDeclaration)[declaration.type="${declaration}"]`,
});

const functions = ["function", exported("FunctionDeclaration")];
const overloads = ["function-overload", exported("TSDeclareFunction")];
const padded = ["if", "for", "while", "do", "switch", "try", ...functions];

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
		jsPlugins: ["@deltafold/oxlint-plugin", "@stylistic/eslint-plugin"],
		categories: {
			correctness: "error",
			suspicious: "error",
		},
		rules: {
			// Effect correctness and anti-pattern rules that `recommended` only warns about.
			"effecttsgo/catch-unfailable-effect": "error",
			"effecttsgo/duplicate-package": "error",
			"effecttsgo/effect-fn-iife": "error",
			"effecttsgo/effect-gen-uses-adapter": "error",
			"effecttsgo/effect-in-failure": "error",
			"effecttsgo/effect-in-void-success": "error",
			"effecttsgo/error-payload-shadows-name": "error",
			"effecttsgo/experimental-api-usage": "error",
			"effecttsgo/generic-effect-services": "error",
			"effecttsgo/global-error-in-effect-catch": "error",
			"effecttsgo/global-error-in-effect-failure": "error",
			"effecttsgo/layer-merge-all-with-dependencies": "error",
			"effecttsgo/lazy-effect": "error",
			"effecttsgo/lazy-promise-in-effect-sync": "error",
			"effecttsgo/leaking-requirements": "error",
			"effecttsgo/multiple-effect-provide": "error",
			"effecttsgo/obsolete-match-import": "error",
			"effecttsgo/obsolete-schema-import": "error",
			"effecttsgo/outdated-api": "error",
			"effecttsgo/prefer-unsafe-constructor": "error",
			"effecttsgo/promise-in-effect-success": "error",
			"effecttsgo/return-effect-in-gen": "error",
			"effecttsgo/run-effect-inside-effect": "error",
			"effecttsgo/schema-class-missing-brand": "error",
			"effecttsgo/schema-class-object-literal": "error",
			"effecttsgo/schema-sync-in-effect": "error",
			"effecttsgo/scope-in-layer-effect": "error",
			"effecttsgo/try-catch-in-effect-gen": "error",
			"effecttsgo/unknown-in-effect-catch": "error",
			// Allow unstable modules in tsconfig.effect.json.
			"effecttsgo/unstable-api-usage": "error",
			// Effect data types use `_tag` as their discriminant.
			"no-underscore-dangle": ["error", { allow: ["_tag"] }],
			"typescript/consistent-type-imports": ["error", { fixStyle: "separate-type-imports" }],
			"import/consistent-type-specifier-style": ["error", "prefer-top-level"],
			"import/no-default-export": "error",
			"import/no-unassigned-import": [
				"error",
				{ allow: ["@tanstack/react-start/server-only"] },
			],
			"deltafold/suppression-reason": "error",
			"@stylistic/padding-line-between-statements": [
				"error",
				{ blankLine: "always", prev: "*", next: [...padded, ...overloads] },
				{ blankLine: "always", prev: padded, next: "*" },
				{ blankLine: "any", prev: overloads, next: [...functions, ...overloads] },
			],
			"unicorn/switch-case-braces": "error",
			"no-case-declarations": "error",
			// @effect/vitest adds Effect-aware test blocks.
			"vitest/no-standalone-expect": [
				"error",
				{
					additionalTestBlockFunctions: [
						"it.effect",
						"it.effect.each",
						"it.live",
						"it.scoped",
						"it.scopedLive",
						"it.flakyTest",
						"it.layer",
						"it.prop",
					],
				},
			],
			"vitest/consistent-vitest-vi": "error",
			"vitest/max-nested-describe": "error",
			"vitest/no-alias-methods": "error",
			"vitest/no-duplicate-hooks": "error",
			"vitest/no-identical-title": "error",
			"vitest/no-import-node-test": "error",
			"vitest/no-interpolation-in-snapshots": "error",
			"vitest/no-large-snapshots": "error",
			"vitest/no-mocks-import": "error",
			"vitest/no-test-prefixes": "error",
			"vitest/no-test-return-statement": "error",
			"vitest/no-unneeded-async-expect-function": "error",
			"vitest/prefer-comparison-matcher": "error",
			"vitest/prefer-each": "error",
			"vitest/prefer-equality-matcher": "error",
			"vitest/prefer-hooks-in-order": "error",
			"vitest/prefer-hooks-on-top": "error",
			"vitest/prefer-importing-vitest-globals": "error",
			"vitest/prefer-spy-on": "error",
			"vitest/prefer-strict-boolean-matchers": "error",
			"vitest/prefer-to-be": "error",
			"vitest/prefer-to-be-object": "error",
			"vitest/prefer-to-have-been-called-times": "error",
			"vitest/prefer-to-have-length": "error",
			"vitest/prefer-todo": "error",
		},
		overrides: [
			{
				files: ["{apps,packages,tools}/*/src/**/*.{ts,tsx}"],
				rules: {
					"deltafold/no-package-name-literal": "error",
					"deltafold/package-config": "error",
					"deltafold/tag-name": "error",
				},
			},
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
