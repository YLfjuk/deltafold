import * as PackageConfig from "../configs/package.ts";

// A first target skips calculation, so there is no calculation result to carry
// the strategy's policy for unchanged members.
export const UnchangedOnInitial = Symbol.for(`~${PackageConfig.name}/UnchangedOnInitial`);
