// Freezes a package's `next` docs and API reference as a released version:
// pnpm run docs:snapshot <pkg> <version>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { styleText } from "node:util";

function fail(message: string): never {
	console.error(styleText("red", message));
	process.exit(1);
}

const args = process.argv.slice(2);
const [pkg = "", version = ""] = args;

if (args.length !== 2) fail("Usage: pnpm run docs:snapshot <pkg> <version>");

if (!/^[a-z0-9][a-z0-9-]*$/.test(pkg)) {
	fail(`"${pkg}" is not a package directory name, such as release.`);
}

if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
	fail(`"${version}" is not a release version, such as 1.2.0.`);
}

const next = `content/docs/packages/${pkg}/versions/next`;
const out = `content/snapshots/${pkg}/${version}`;
const manifestPath = `../../packages/${pkg}/package.json`;

if (!existsSync(next)) fail(`${next} does not exist.`);

if (!existsSync(manifestPath)) fail(`${manifestPath} does not exist.`);

// A published snapshot stays as it was released.
if (existsSync(out)) fail(`${out} already exists.`);

/** Runs a Node.js script with this process's Node.js, which needs no shell on Windows. */
const run = (script: string, scriptArgs: ReadonlyArray<string>) =>
	execFileSync(process.execPath, [fileURLToPath(script), ...scriptArgs], { stdio: "inherit" });

// A package such as the CLI exports only its manifest, so it has no API reference.
const { exports = {} } = JSON.parse(readFileSync(manifestPath, "utf8"));
const hasApi = Object.keys(exports).some((subpath) => subpath !== "./package.json");

// Built in a temporary directory, so a failed step leaves no partial snapshot behind.
const staging = mkdtempSync(join(tmpdir(), "deltafold-snapshot-"));

try {
	cpSync(next, staging, { recursive: true });

	// The changelog heading for 1.2.0 has the anchor #120.
	const changelog = `/docs/packages/${pkg}/changelog#${version.replaceAll(".", "")}`;
	const meta = { title: version, root: "version", pages: ["...", `[Changelog](${changelog})`] };
	writeFileSync(join(staging, "meta.json"), `${JSON.stringify(meta)}\n`);

	if (hasApi) {
		const apiReference = import.meta.resolve("@deltafold/api-reference/package.json");
		const { bin } = JSON.parse(readFileSync(fileURLToPath(apiReference), "utf8"));
		const generator = new URL(bin["api-reference"], apiReference).href;
		run(generator, ["package", pkg, "--out", join(staging, "api")]);
	}

	run(import.meta.resolve("vite-plus/bin"), ["fmt", staging]);
	cpSync(staging, out, { recursive: true });
} finally {
	rmSync(staging, { recursive: true, force: true });
}

console.log(styleText("green", `Snapshot written to ${out}`));
