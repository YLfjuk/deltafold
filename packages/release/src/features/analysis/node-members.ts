/**
 * Members of `node:module` that neither give the module again nor make a loader. A member that
 * is not here, such as `_load` or `prototype`, can lead to `createRequire`.
 */
export const harmlessMembers: ReadonlySet<string> = new Set([
	"SourceMap",
	"builtinModules",
	"constants",
	"enableCompileCache",
	"findPackageJSON",
	"findSourceMap",
	"flushCompileCache",
	"getCompileCacheDir",
	"getSourceMapsSupport",
	"isBuiltin",
	"register",
	"registerHooks",
	"setSourceMapsSupport",
	"stripTypeScriptTypes",
	"syncBuiltinESMExports",
]);
