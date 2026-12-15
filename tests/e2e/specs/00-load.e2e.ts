import { browser, expect } from "@wdio/globals";

describe("loading", () => {
	it("starts every part of the station", async () => {
		const parts = await browser.executeObsidian(({ app }) => {
			const plugin = (app as never as { plugins: { plugins: Record<string, Record<string, unknown>> } }).plugins
				.plugins["image-station"];
			return ["engine", "library", "history", "actions", "display"].filter((part) => plugin?.[part]);
		});
		expect(parts).toEqual(["engine", "library", "history", "actions", "display"]);
	});
});
