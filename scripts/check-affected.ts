// Runs the checks of `pnpm run check`, with typecheck, build, and test limited to the packages
// changed since the merge base with the base branch, and their dependents. Changes to shared
// files, or a merge base that Git cannot find, run the full check instead.
import { spawnSync } from "node:child_process";

const packageRoots = ["apps/", "packages/", "tools/"];

// Root paths that no check reads. Format and lint still cover them.
const unsharedPaths = [
	".agents/",
	".changeset/",
	".claude/",
	".github/",
	".vscode/",
	"notes/",
	"scripts/",
	"LICENSE",
];

const git = (args: readonly string[]) => {
	const result = spawnSync("git", args, { encoding: "utf8" });

	return result.status === 0 ? result.stdout.trim() : undefined;
};

const run = (command: string, env = process.env) => {
	console.log(`\n> ${command}`);
	const { status } = spawnSync(command, { stdio: "inherit", shell: true, env });

	if (status !== 0) {
		process.exit(status ?? 1);
	}
};

function fullCheck(reason: string): never {
	console.log(`${reason} Running the full check.`);
	run("pnpm run check");
	process.exit(0);
}

const isPackageFile = (path: string) =>
	packageRoots.some((root) => path.startsWith(root) && path.includes("/", root.length));

const isUnshared = (path: string) =>
	unsharedPaths.some((prefix) => path.startsWith(prefix)) ||
	(!path.includes("/") && path.endsWith(".md"));

const candidates = process.env.TURBO_SCM_BASE
	? [process.env.TURBO_SCM_BASE]
	: ["origin/main", "main"];
const base = candidates.find((ref) => git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]));

if (base === undefined) {
	fullCheck(`No base ref found (tried ${candidates.join(", ")}).`);
}

if (git(["rev-parse", "--is-shallow-repository"]) !== "false") {
	fullCheck("The repository is shallow, so the merge base may be wrong.");
}

const mergeBase = git(["merge-base", base, "HEAD"]);

if (!mergeBase) {
	fullCheck(`HEAD has no merge base with ${base}.`);
}

const tracked = git(["diff", "--name-only", "--no-renames", "-z", mergeBase]);
const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"]);

if (tracked === undefined || untracked === undefined) {
	fullCheck("Git could not list the changed files.");
}

const changed = `${tracked}\0${untracked}`.split("\0").filter((path) => path !== "");
const shared = changed.filter((path) => !isPackageFile(path) && !isUnshared(path));

if (shared.length > 0) {
	fullCheck(`Shared files changed: ${shared.join(", ")}.`);
}

console.log(`${changed.length} files changed since ${base} (${mergeBase.slice(0, 10)}).`);

run("pnpm run format:check");
run("pnpm run lint");

const affectedEnv = { ...process.env, TURBO_SCM_BASE: mergeBase };

for (const task of ["typecheck", "build", "test"]) {
	run(`turbo run ${task} --affected`, affectedEnv);
}
