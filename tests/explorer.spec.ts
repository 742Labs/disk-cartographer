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
