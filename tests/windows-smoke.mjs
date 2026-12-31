// Drives only a new WebView2 process on a disposable GitHub-hosted runner.
// No debugging switch or test-only paths are part of the installed program.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";

assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
assert.equal(process.platform, "win32");
const parent = process.env.DC_DOCUMENTS;
assert.ok(
	parent &&
		resolve(parent).toLowerCase() ===
			join(process.env.USERPROFILE, "Documents").toLowerCase(),
);
// Hosted Windows images already contain tool directories. Only create
// files inside an atomically allocated test directory and scope to it.
mkdirSync(parent, { recursive: true });
const owned = mkdtempSync(join(parent, "Cartographer-Test-"));
const docs = join(owned, "Documents");
const archive = join(docs, "Projects", "Archive");
mkdirSync(archive, { recursive: true });
writeFileSync(join(archive, "Studio.vhdx"), Buffer.alloc(8 * 1024 * 1024));
writeFileSync(join(docs, "Workshop.mp4"), Buffer.alloc(3 * 1024 * 1024));

// Connect only to this app's new profile. Avoid a fixed port and the
// HTTP discovery endpoint, which can be intercepted by runner proxies.
const portFile = join(
	process.env.WEBVIEW2_USER_DATA_FOLDER,
	"EBWebView",
	"DevToolsActivePort",
);
let endpoint;
for (let i = 0; i < 60 && !endpoint; i++) {
	try {
		const [port, path] = (await readFile(portFile, "utf8"))
			.trim()
			.split(/\r?\n/);
		if (/^\d+$/.test(port) && /^\/devtools\/browser\/[a-f0-9-]+$/i.test(path))
			endpoint = "ws://127.0.0.1:" + port + path;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	if (!endpoint) await wait(500);
}
assert.ok(endpoint, "Test WebView2 profile did not publish its port");
const browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
try {
	const ctx = browser.contexts()[0];
	ctx.setDefaultTimeout(15000);
	const page = ctx.pages()[0] ?? (await ctx.waitForEvent("page"));
	await page.waitForURL("http://tauri.localhost/**");
	page.setDefaultTimeout(12000);
	await page.getByRole("button", { name: "Documents", exact: true }).click();
	const search = page.getByLabel("Search names and paths");
	await search.fill(basename(owned) + "/Documents");
	// Old rows can have "Documents" as a subtitle while search debounces.
	const fixture = page
		.locator("#rank button strong")
		.filter({ hasText: /^Documents$/ });
	await fixture.dblclick();
	await expect(page.locator(".crumbs button")).toHaveCount(3);
	await expect(page.locator(".crumbs button").last()).toHaveText("Documents");
	const map = page.locator("#map"),
		chosen = page.locator("#inspect > h2");
	await expect(chosen).toHaveText("Studio.vhdx");
	await expect(map).toHaveAttribute("data-renderer", "webgl");
	console.log(
		"WebView2",
		browser.version(),
		await page.evaluate(() => {
			const gl = document.querySelector("#map canvas").getContext("webgl2");
			const debug = gl.getExtension("WEBGL_debug_renderer_info");
			return gl.getParameter(
				debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER,
			);
		}),
	);
	const box = await map.boundingBox();
	assert.ok(box);
	const x = box.x + box.width * 0.36,
		y = box.y + box.height * 0.5;
	await page.locator("#rank button").nth(1).click();
	await expect(chosen).toHaveText("Workshop.mp4");
	await page.mouse.click(x, y);
	await expect(chosen).toHaveText("Studio.vhdx");
	await page.mouse.down({ button: "middle" });
	await page.mouse.move(x + 120, y - 65, { steps: 9 });
	await page.mouse.up({ button: "middle" });
	await expect
		.poll(async () => Number(await map.getAttribute("data-angle")))
		.toBeCloseTo(0.435, 1);
	await expect
		.poll(async () => Number(await map.getAttribute("data-pitch")))
		.toBeGreaterThan(1);
	await expect(chosen).toHaveText("Studio.vhdx");
	await page.keyboard.press("f");
	await expect(map).toHaveAttribute("data-flat", "true");
	await page.mouse.click(x, y, { button: "middle" });
	await expect(map).toHaveAttribute("data-flat", "true");
	await map.focus();
	await page.keyboard.press("Enter");
	await expect(page.locator(".crumbs button").last()).toContainText("Archive");
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(page.locator("#inspect .metric")).toContainText("of Documents");
	await page
		.locator("#map canvas")
		.first()
		.evaluate((el) => {
			el.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext();
		});
	await expect(map).toHaveAttribute("data-renderer", "cpu");
	await page.locator("#rank button").nth(1).click();
	await expect(chosen).toHaveText("Workshop.mp4");
	writeFileSync(join(docs, "Interview.mp4"), Buffer.alloc(10 * 1024 * 1024));
	await page.getByRole("button", { name: "Rescan" }).click();
	await expect(page.locator("#rank button").first()).toContainText(
		"Interview.mp4",
	);
	await expect(chosen).toHaveText("Workshop.mp4");
	// Create enough ordinary paths for progress and immediate cancellation.
	const batch = join(docs, "Frames");
	mkdirSync(batch);
	for (let i = 0; i < 12000; i++)
		writeFileSync(join(batch, "Frame-" + i + ".txt"), "a");
	// Act on the first enabled Cancel button even on very fast filesystems.
	await page.evaluate(() => {
		const observer = new MutationObserver(() => {
			const cancel = Array.from(document.querySelectorAll("button")).find(
				(b) => b.textContent.trim() === "Cancel" && !b.disabled,
			);
			if (cancel) {
				observer.disconnect();
				cancel.click();
			}
		});
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
		});
	});
	await page.getByRole("button", { name: "Rescan" }).click();
	await expect(page.locator(".warning")).toContainText("Cancelled");
	console.log(
		"Installed Windows scan, selection, orbit, Flat, history, fallback, rescan and cancellation passed",
	);
} finally {
	await browser.close();
}
