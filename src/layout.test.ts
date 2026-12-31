import { expect, it } from "vitest";
import { bounds, squarify, areaShare } from "./layout";
import { exact, format, percent } from "./model";
it("conserves footprints at each level for either projection", () => {
	const pieces = squarify(
		[52, 12, 8, 8].map((n, id) => ({ bytes: String(n * 1e9), id })),
		bounds,
	);
	expect(areaShare(pieces[0].box)).toBeCloseTo(0.65, 10);
	const project = squarify(
		[
			{ bytes: "48000000000", id: 0 },
			{ bytes: "4000000000", id: 1 },
		],
		pieces[0].box,
	);
	expect(areaShare(project[0].box)).toBeCloseTo(0.6, 10);
	expect(percent("48", "52")).toBe("92.31%");
	expect(percent("7", "80")).toBe("8.75%");
	expect(format("80000000000")).toBe("80 GB");
	expect(exact("9007199254740993")).toBe("9,007,199,254,740,993 bytes");
});
it("tiles arbitrary weights without overlap, in stable order, excluding zero", () => {
	for (let n = 0; n < 70; n++) {
		const data = Array.from({ length: n }, (_, id) => ({
			id,
			bytes: String((id * 21377 + n * 13) % 41),
		}));
		const sum = data.reduce((s, x) => s + Number(x.bytes), 0);
		const pieces = squarify(data, bounds);
		expect(pieces).toEqual(squarify([...data].reverse(), bounds));
		expect(pieces.reduce((s, x) => s + areaShare(x.box), 0)).toBeCloseTo(
			sum ? 1 : 0,
			8,
		);
		for (const [i, { box: a, node }] of pieces.entries()) {
			expect(areaShare(a)).toBeCloseTo(Number(node.bytes) / sum, 8);
			for (const { box: b } of pieces.slice(i + 1)) {
				if (
					a.x < b.x + b.w - 1e-8 &&
					b.x < a.x + a.w - 1e-8 &&
					a.y < b.y + b.h - 1e-8 &&
					b.y < a.y + a.h - 1e-8
				)
					throw Error("overlap");
			}
		}
	}
	expect(squarify([{ id: 0, bytes: "0" }], bounds)).toEqual([]);
});
