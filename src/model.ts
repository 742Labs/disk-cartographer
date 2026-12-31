export type Metric = "allocated" | "logical";
export type Tab = "files" | "folders" | "entries" | "skipped" | "search";
export interface Query {
	scope: number;
	metric: Metric;
	tab: Tab;
	sort: "size" | "name" | "modified";
	descending: boolean;
	offset: number;
	limit: number;
	selected: number | null;
	search: string;
	extension: string;
	kind: string;
	min: string;
}
export const blank = { search: "", extension: "", kind: "", min: "0" };
export const home: Query = {
	scope: 0,
	metric: "allocated",
	tab: "files",
	sort: "size",
	descending: true,
	offset: 0,
	limit: 80,
	selected: null,
	...blank,
};
export interface Item {
	links: string;
	id: number;
	parent: number | null;
	name: string;
	path: string;
	relative: string;
	kind: "file" | "folder" | "skipped";
	bytes: string;
	logical: string | null;
	allocated: string | null;
	alias: string | null;
	identity: string | null;
	modified: string | null;
	count: string;
	skipped: string;
	reason: string | null;
	color: number;
}
export interface Tile extends Item {
	children: Tile[];
	group: boolean;
	groupOffset: string;
	active: boolean;
	matched: boolean;
}
export interface View {
	scope: Item;
	selected: Item | null;
	crumbs: Item[];
	rows: Item[];
	legend: Item[];
	map: Tile[];
	total: string;
	matched: string;
	matchedCount: string;
	direct: string;
	reasons: Record<string, string>;
	cancelled: boolean;
	rank: string | null;
}
export interface Volume {
	id: string;
	name: string;
	path: string;
	capacity: string | null;
	free: string | null;
	used: string | null;
	unavailable: string | null;
}
export interface Progress {
	files: string;
	folders: string;
	bytes: string;
	skipped: string;
	elapsedMs: string;
}
const palette = [
	"#59dcca",
	"#faac72",
	"#b69afc",
	"#78baff",
	"#f4d379",
	"#f78ea8",
	"#88d58b",
	"#96abc2",
];
export const color = (index: number) => palette[index % palette.length];
export const count = (n: string) => BigInt(n).toLocaleString("en-US");
export const exact = (n: string | null) =>
	n === null ? "Unknown" : count(n) + " bytes";
export function ratio(bytes: string, total: string) {
	return total === "0" ? 0 : Number(BigInt(bytes)) / Number(BigInt(total));
}
export function percent(bytes: string, total: string) {
	const p = ratio(bytes, total) * 100;
	return p > 0 && p < 0.01 ? "<0.01%" : String(+p.toFixed(2)) + "%";
}
export function format(bytes: string | null) {
	if (bytes === null) return "Unknown";
	const n = BigInt(bytes);
	if (n < 1000n) return n + " B";
	const units = ["B", "kB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];
	const unit = Math.min(
		units.length - 1,
		Math.floor((n.toString().length - 1) / 3),
	);
	return (
		+ratio(bytes, (1000n ** BigInt(unit)).toString()).toFixed(
			Math.min(unit + 1, 4),
		) +
		" " +
		units[unit]
	);
}
export function measured(item: Item, metric: Metric) {
	return item.kind === "skipped" ||
		(item.kind === "file" && item[metric] === null)
		? null
		: item.bytes;
}
export function matches(q: Query) {
	return !!(q.search || q.kind || q.extension || BigInt(q.min || "0"));
}
