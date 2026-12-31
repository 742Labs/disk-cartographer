import { expect, test } from "@playwright/test";

test("no unsolicited scans, remote requests or file launch; only exact native item IDs", async ({
	page,
}) => {
	const outside: string[] = [];
	page.on("request", (r) => {
		if (
			!r.url().startsWith("http://127.0.0.1:1421/") &&
			!r.url().startsWith("data:")
		)
			outside.push(r.url());
	});
	await page.goto("/?fixture=one");
	const calls = () =>
		page.evaluate(
			() =>
				Reflect.get(window, "calls") as [
					string,
					{ id?: number; serial?: number; action?: string },
				][],
		);
	await expect(page.getByText("Documents", { exact: true })).toBeVisible();
	expect((await calls()).map(([name]) => name)).toEqual(["choices"]);
	await page.getByText("Documents", { exact: true }).click();
	await page.locator("#rank button").first().click();
	const inspect = page.locator("#inspect");
	await expect(inspect).toContainText("Studio.vhdx");
	await page.getByRole("button", { name: "Properties and actions" }).click();
	await expect(page.getByRole("dialog")).toContainText("48,000,000,000 bytes");
	expect((await calls()).some(([n]) => n === "file_action")).toBe(false);
	await page.getByRole("dialog").getByText("Reveal in Explorer").click();
	const list = await calls();
	const chosen = list.find(([name]) => name === "eligibility")?.[1].id;
	expect(chosen).toBeGreaterThan(0);
	expect(list.find(([n]) => n === "file_action")?.[1]).toEqual({
		action: "reveal",
		serial: 1,
		id: chosen,
	});
	expect(outside).toEqual([]);
});

test("search, extension and minimum preserve scope and logical units", async ({
	page,
}) => {
	await page.goto("/?fixture=one");
	await page.getByText("Documents", { exact: true }).click();
	await page.getByLabel("Search names and paths").fill("Recordings");
	await page.getByRole("button", { name: "Filters", exact: true }).click();
	await page.getByLabel("Extension").fill("mp4");
	await page.getByLabel("Minimum bytes").fill("3000000000");
	await expect(page.locator(".matched")).toContainText("10 GB matched");
	await expect(page.locator("#rank button")).toHaveCount(2);
	await expect(page.locator("#inspect .metric")).toContainText(
		"8.75% of Documents",
	);
	await expect(page.locator(".totals")).toContainText("80 GB");
	await page.getByLabel("Search names and paths").fill("nonexistent");
	await expect(page.locator("#rank")).toContainText("No matches");
	await page.getByRole("button", { name: "Clear filters" }).first().click();
	await page.getByLabel("Size metric").selectOption("logical");
	await expect(page.locator(".totals")).toContainText("80 GB logical");
	await page.getByRole("button", { name: "All entries" }).click();
	await page.getByLabel("Sort entries").selectOption("name");
	await page.getByLabel("Reverse order").click();
	await expect(page.locator("#rank button").first()).toContainText("Backups");
});

test("aggregate expands into bounded pages and a selected frame retains its share", async ({
	page,
}) => {
	await page.goto("/?fixture=many");
	await page.getByText("Documents", { exact: true }).click();
	await page.getByText("Explore this folder").click();
	await expect(page.locator(".totals")).toContainText("9,600 files");
	await expect(page.locator("#rank button")).toHaveCount(80);
	await page.getByRole("button", { name: "Next page" }).click();
	const frame = page.locator("#rank button").first();
	await expect(frame).toContainText("Frame-0081");
	await frame.click();
	await expect(page.locator("#inspect .metric")).toContainText("of Archive");
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(page.locator("#inspect .metric")).toContainText(
		"60% of Documents",
	);
});
test("an older response cannot replace a more recent filter", async ({
	page,
}) => {
	let release: () => void = () => {};
	const pending = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/__fixture", async (route) => {
		const data = route.request().postDataJSON();
		if (data.query.search === "Bench") await pending;
		await route.continue();
	});
	await page.goto("/?fixture=one");
	await page.getByRole("button", { name: "Documents", exact: true }).click();
	await expect(page.locator("#inspect h2").first()).toHaveText("Studio.vhdx");
	const input = page.getByLabel("Search names and paths");
	const older = page.waitForRequest(
		(req) =>
			req.url().endsWith("__fixture") &&
			req.postDataJSON().query.search === "Bench",
	);
	await input.fill("Bench");
	await older;
	await input.fill("Intro");
	// Hold the earlier result beyond the input debounce.
	await page.waitForTimeout(250);
	release();
	await expect(page.locator("#rank button")).toHaveCount(1);
	await expect(page.locator("#inspect > h2")).toHaveText("Intro.mp4");
	await expect(page.locator(".matched")).toContainText("2 GB");
});

test("small high-contrast windows retain the keyboard and list workflow", async ({
	page,
}) => {
	await page.setViewportSize({ width: 760, height: 580 });
	await page.emulateMedia({
		colorScheme: "light",
		reducedMotion: "reduce",
		forcedColors: "active",
	});
	await page.goto("/?fixture=one");
	await page.getByText("Documents", { exact: true }).click();
	await page.getByRole("button", { name: "Folders", exact: true }).click();
	const folder = page.locator("#rank button").first();
	await expect(folder).toContainText("Projects");
	await folder.focus();
	await page.keyboard.press("Space");
	await expect(page.locator("#inspect > h2")).toHaveText("Projects");
	await page.keyboard.press("Enter");
	await expect(page.locator(".totals")).toContainText("52 GB");
	await expect(page.locator(".metric")).toContainText("92.31% of Projects");
	await page.keyboard.press("Alt+ArrowLeft");
	await expect(page.locator(".totals")).toContainText("80 GB");
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth),
	).toBeLessThanOrEqual(760);
});

test("unavailable 3D starts in Flat and retains accessible rankings", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const original = HTMLCanvasElement.prototype.getContext;
		Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
			value: function (
				this: HTMLCanvasElement,
				name: string,
				...args: unknown[]
			) {
				return name === "webgl2"
					? null
					: Reflect.apply(original, this, [name, ...args]);
			},
		});
	});
	await page.goto("/?fixture=one");
	await page.getByText("Documents", { exact: true }).click();
	await expect(page.locator("#map")).toHaveAttribute("data-renderer", "cpu");
	await expect(page.getByRole("button", { name: "3D" })).toBeDisabled();
	await page.locator("#rank button").nth(1).click();
	await expect(page.locator("#inspect > h2")).toHaveText("Workshop.mp4");
});
