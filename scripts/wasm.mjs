import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CRATES } from "./crates.mjs";

/**
 * Builds the Rust parts into wasm/<name>. The type declarations are kept in git, because the directory scanner reads
 * the sources without building them. The rest is made here and ignored.
 */
const root = resolve(import.meta.dirname, "..");
const check = process.argv.includes("--check");
const flags = ["-Ctarget-feature=+simd128"];
// Panic messages carry source paths. Map them, so that every machine builds the same bytes and none names its owner.
const homes = new Map([
	[homedir(), "/build"],
	[resolve(process.env.CARGO_HOME ?? join(homedir(), ".cargo")), "/build/.cargo"],
	[resolve(process.env.RUSTUP_HOME ?? join(homedir(), ".rustup")), "/build/.rustup"],
	[root, "/src"],
]);
for (const [from, to] of [...homes])
	try {
		homes.set(realpathSync(from), to);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
for (const [from, to] of [...homes].sort(([a], [b]) => a.length - b.length))
	flags.push(`--remap-path-prefix=${from}=${to}`);

const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") };
delete env.RUSTFLAGS;

for (const name of CRATES) {
	const out = mkdtempSync(join(tmpdir(), `image-station-${name}-`));
	try {
		const { status, error } = spawnSync(
			"wasm-pack",
			[
				"build",
				`crates/${name}`,
				"--target",
				"web",
				"--release",
				"--no-pack",
				"--out-dir",
				out,
				"--out-name",
				name,
				"--",
				"--locked",
			],
			{ cwd: root, env, stdio: "inherit" },
		);
		if (error) throw error;
		if (status) process.exit(status);
		const types = readFileSync(join(out, `${name}.d.ts`), "utf8")
			.replace(/^\/\* (?:eslint|tslint)[^\n]*\n/gm, "")
			.replace(/\bany\b(?=[;,)\]]| *=>)/g, "unknown")
			// The raw exports are nobody's business and differ with every build.
			.replace(/(interface InitOutput \{\n)[^}]*?( *readonly memory:[^\n]*\n)[^}]*\}/, "$1$2}");
		const kept = join(root, "wasm", `${name}.d.ts`);
		if (check && readFileSync(kept, "utf8") !== types)
			throw new Error(`wasm/${name}.d.ts is out of date. Run "pnpm run wasm" and commit it.`);
		writeFileSync(kept, types);
		writeFileSync(join(root, "wasm", `${name}.js`), readFileSync(join(out, `${name}.js`)));
		writeFileSync(join(root, "wasm", `${name}.wasm`), readFileSync(join(out, `${name}_bg.wasm`)));
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
}
