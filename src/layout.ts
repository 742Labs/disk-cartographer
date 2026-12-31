import { type Tile, format, percent, color, count, ratio } from "./model";
import type { Parcel } from "./map";

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}
interface Weighted {
	bytes: string;
	id: number;
}
export const bounds = { x: 0, y: 0, w: 1100, h: 680 };
// Bruls, Huizing & van Wijk. Fit rows against the shorter remaining side.
// Each last segment closes the row exactly, before any decorative inset.
export function squarify<T extends Weighted>(items: T[], rect: Rect) {
	const sorted = items
		.filter((t) => BigInt(t.bytes) > 0n)
		.sort((a, b) => {
			const delta = BigInt(b.bytes) - BigInt(a.bytes);
			return delta === 0n ? a.id - b.id : delta < 0n ? -1 : 1;
		});
	let remaining = sorted.reduce((acc, t) => acc + BigInt(t.bytes), 0n);
	const result: { node: T; box: Rect }[] = [];
	let { x, y, w, h } = rect;
	for (let start = 0; start < sorted.length; ) {
		const wide = w >= h;
		const short = wide ? h : w,
			long = wide ? w : h;
		const scale = long / short;
		const max = BigInt(sorted[start].bytes);
		let sum = 0n,
			best = Infinity,
			end = start;
		while (end < sorted.length) {
			const min = BigInt(sorted[end].bytes);
			const next = sum + min;
			const f = (Number(next) / Number(remaining)) * scale;
			const worst = Math.max(
				(f * Number(next)) / Number(min),
				Number(max) / Number(next) / f,
			);
			if (end > start && worst > best) break;
			best = worst;
			sum = next;
			end++;
		}
		const thickness = (long * Number(sum)) / Number(remaining);
		let offset = 0;
		for (let i = start; i < end; i++) {
			const node = sorted[i];
			const length =
				i === end - 1
					? Math.max(0, short - offset)
					: (short * Number(node.bytes)) / Number(sum);
			result.push({
				node,
				box: wide
					? { x, y: y + offset, w: thickness, h: length }
					: { x: x + offset, y, w: length, h: thickness },
			});
			offset += length;
		}
		remaining -= sum;
		// Compute from integer remainder to avoid losing small tails after huge files.
		const rest = (long * Number(remaining)) / Number(remaining + sum);
		if (wide) {
			x += thickness;
			w = rest;
		} else {
			y += thickness;
			h = rest;
		}
		start = end;
	}
	return result;
}
export function layout(tiles: Tile[], total: string) {
	const parcels: Parcel[] = [],
		items = new Map<number, Tile>();
	const pending = [{ children: tiles, box: bounds }];
	while (pending.length) {
		const parent = pending.pop()!;
		for (const { node: n, box } of squarify(parent.children, parent.box)) {
			items.set(n.id, n);
			if (n.children.length) {
				pending.push({ children: n.children, box });
				continue;
			}
			const { x, y, w, h } = box,
				p = parent.box;
			const boundary =
				Number(x === p.x) +
				2 * Number(y === p.y) +
				4 * Number(Math.abs(x + w - p.x - p.w) < 1e-7) +
				8 * Number(Math.abs(y + h - p.y - p.h) < 1e-7);
			parcels.push({
				...box,
				id: n.id,
				name: n.name,
				color: color(n.color),
				size: format(n.bytes),
				share: percent(n.bytes, total),
				group: n.group ? count(n.count) + " files" : undefined,
				active: n.active,
				dim: !n.matched,
				boundary,
			});
		}
	}
	return { parcels, items };
}
export const areaShare = (b: Rect) =>
	ratio(String(Math.round(b.w * b.h * 1e6)), String(bounds.w * bounds.h * 1e6));
