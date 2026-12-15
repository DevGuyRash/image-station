import * as path from "node:path";

/** minimum = the oldest app the manifest promises, on the oldest installer it accepts; latest = newest public app; mobile = phone emulation. */
const profiles = {
	minimum: { app: "1.13.4", installer: "1.5.8", mobile: false },
	latest: { app: "latest", installer: "latest", mobile: false },
	mobile: { app: "1.13.4", installer: "1.5.8", mobile: true },
} as const;

const name = process.env.IMAGE_STATION_E2E_PROFILE ?? "minimum";
if (!(name in profiles)) throw new Error(`unknown IMAGE_STATION_E2E_PROFILE=${name}`);
const profile = profiles[name as keyof typeof profiles];

export const config: WebdriverIO.Config = {
	runner: "local",
	framework: "mocha",
	specs: ["./tests/e2e/specs/**/*.e2e.ts"],
	// Two windows on one virtual screen cover each other, and a covered window stops drawing.
	maxInstances: 1,
	capabilities: [
		{
			browserName: "obsidian",
			browserVersion: profile.app,
			"wdio:obsidianOptions": {
				installerVersion: profile.installer,
				plugins: ["."],
				vault: "tests/e2e/vault",
				...(profile.mobile ? { emulateMobile: true } : {}),
			},
			...(profile.mobile
				? {
						"goog:chromeOptions": {
							mobileEmulation: { deviceMetrics: { width: 390, height: 844 } },
						},
					}
				: {}),
		} as WebdriverIO.Capabilities,
	],
	services: ["obsidian"],
	reporters: ["obsidian"],
	cacheDir: path.resolve(process.env.IMAGE_STATION_OBSIDIAN_CACHE ?? ".obsidian-cache"),
	waitforTimeout: 10_000,
	mochaOpts: { ui: "bdd", timeout: 180_000 },
	logLevel: "warn",
};
