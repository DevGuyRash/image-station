import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Launch the E2E suite on a virtual display where one is available.
 *
 * Obsidian is a real window. Without this it takes focus every time it starts,
 * and the suite starts it many times per run — enough to make the machine
 * unusable while tests are running. Nothing about the display changes what the
 * DOM does, so the specs are unaffected either way.
 *
 * Falls back to running the suite directly where Xvfb does not exist (macOS,
 * Windows, minimal CI images) so a missing display server can never be the
 * reason a run fails. Re-entry is guarded so an outer `xvfb-run` — as CI or a
 * developer may already use — does not nest a second virtual display.
 */
const forwarded = process.argv.slice(2);
const wdio = ["run", "wdio.conf.mts", ...forwarded];

const alreadyVirtual = process.env.IMAGE_STATION_E2E_XVFB === "1";
const canVirtualize = process.platform === "linux" && !spawnSync("xvfb-run", ["--help"], { stdio: "ignore" }).error;

/**
 * Xvfb provides an X11 display and nothing else. Electron prefers Wayland
 * whenever `WAYLAND_DISPLAY` is set, so on a Wayland desktop the test window
 * connects straight to the real compositor and Xvfb is bypassed — the windows
 * appear and steal focus despite the wrapper. Hiding the Wayland socket from
 * the child forces the X11 backend, which is the virtual display.
 */
function virtualDisplayEnv() {
	const env = { ...process.env, IMAGE_STATION_E2E_XVFB: "1" };
	delete env.WAYLAND_DISPLAY;
	env.XDG_SESSION_TYPE = "x11";
	env.ELECTRON_OZONE_PLATFORM_HINT = "x11";
	return env;
}

/** A laptop-sized screen: layouts and vh-based picture sizes are measured against it. */
const VIRTUAL_SCREEN = "-screen 0 1440x900x24";

/**
 * Obsidian listens for its command line on a socket in the runtime folder and
 * removes that socket when it closes. Sharing the folder would cut off the
 * Obsidian that the person running these tests has open.
 */
const runtimeDir = process.platform === "linux" ? mkdtempSync(join(tmpdir(), "image-station-e2e-")) : null;
if (runtimeDir) process.env.XDG_RUNTIME_DIR = runtimeDir;

const run =
	!alreadyVirtual && canVirtualize
		? spawnSync("xvfb-run", ["-a", "-s", VIRTUAL_SCREEN, "wdio", ...wdio], {
				stdio: "inherit",
				env: virtualDisplayEnv(),
			})
		: spawnSync("wdio", wdio, { stdio: "inherit" });

if (runtimeDir) rmSync(runtimeDir, { recursive: true, force: true });
if (run.error) {
	console.error(`image-station: could not start the E2E runner — ${run.error.message}`);
	process.exit(1);
}
process.exit(run.status ?? 1);
