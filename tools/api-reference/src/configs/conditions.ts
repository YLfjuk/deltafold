import baseTsConfig from "../../../../tsconfig.base.json" with { type: "json" };

/** Export conditions that point at a workspace package's TypeScript source. */
export const sourceConditions: ReadonlyArray<string> =
	baseTsConfig.compilerOptions.customConditions;
