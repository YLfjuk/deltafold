import * as PackageConfig from "../configs/package.ts";

// An exact first target skips calculation but can still conflict with plan input.
export const ValidateInitial = Symbol.for(`~${PackageConfig.name}/ValidateInitial`);
