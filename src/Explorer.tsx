import { type ReactNode, useState, useEffect, useRef, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
	ArrowLeft,
	ArrowRight,
	ArrowUp,
	ChevronRight,
	Folder,
	FolderOpen,
	Search,
	RefreshCw,
	PanelRight,
	Box,
	PanelsTopLeft,
	RotateCcw,
	RotateCw,
	Scan,
	Focus,
	Maximize,
	Plus,
	Minus,
	HardDrive,
	Film,
	Archive,
	FileText,
	FileWarning,
	SlidersHorizontal,
	X,
	ArrowDown,
	ChevronUp,
	ChevronDown,
} from "lucide-react";
import {
	Terrain,
	adjust,
	focus,
	initialCamera,
	type Camera,
	type Command,
} from "./map";
import { layout } from "./layout";
import { Inspector } from "./Inspector";
import {
	home as defaults,
	blank,
	matches,
	measured,
	percent,
	count,
	color,
	format,
	exact,
	type Item,
	type Query,
	type View,
	type Volume,
	type Tab,
	type Tile,
} from "./model";

interface Props {
	title: ReactNode;
	serial: number;
	drive?: Volume;
	home: () => void;
	initial?: Place;
	rescan: (place?: Place) => void;
	windows: boolean;
	notify: (s: string) => void;
}
export interface Place {
	q: Query;
	camera: Camera;
	group?: number;
}
const start: Place = { q: defaults, camera: initialCamera() };
const tabs: [Tab, string][] = [
	["files", "Largest files"],
	["folders", "Folders"],
	["entries", "All entries"],
];
function fileIcon(n: Item) {
	if (n.kind === "skipped") return FileWarning;
	if (n.kind === "folder") return Folder;
	if (/\.(mp4|avi|mkv|mov)$/i.test(n.name)) return Film;
	if (/\.(zip|7z|tar|rar|gz)$/i.test(n.name)) return Archive;
	if (/\.(vhdx?|vdi|vmdk|iso)$/i.test(n.name)) return HardDrive;
	return FileText;
}
export function Explorer(props: Props) {
	const { serial, notify } = props;
	const [place, setPlace] = useState(props.initial ?? start);
	const { q, camera } = place;
	const [history, setHistory] = useState<{ past: Place[]; future: Place[] }>({
		past: [],
		future: [],
	});
	const [view, setView] = useState<View>();
	const [fallback, setFallback] = useState(false);
	const [hidden, hide] = useState(false),
		[advanced, expand] = useState(false);
	const [error, setError] = useState("");
	const [preview, showPreview] = useState<Item>();
	const [text, setText] = useState(q.search);
	const [theme, setTheme] = useState(
		document.documentElement.dataset.theme ?? "system",
	);
	const autoScroll = useRef(!!props.initial?.q.selected);
	const rows = useRef<HTMLDivElement>(null);
	// Only one native query may run at a time. A newer request supersedes
	// queued input before any stale work reaches the index.
	const activeQuery = useRef(Promise.resolve());
	const scopes = useRef<HTMLElement>(null);
	const search = useRef<HTMLInputElement>(null);
	const { parcels: original, items } = useMemo(
		() => layout(view?.map ?? [], view?.scope.bytes ?? "0"),
		[view],
	);
	const group = place.group === undefined ? undefined : items.get(place.group);
	const parcels = useMemo(
		() =>
			group
				? original.map((parcel) => ({
						...parcel,
						active: parcel.id === group.id,
					}))
				: original,
		[group, original],
	);
	const selected = group ?? view?.selected;
	const scope = view?.scope;
	const filtered = matches(q);
	const flat = camera.flat || fallback;
	function patch(edit: Partial<Query>) {
		setPlace((prev) => ({
			...prev,
			group: undefined,
			q: { ...prev.q, ...edit },
		}));
	}
	function changeCamera(next: Camera) {
		setPlace((prev) => ({ ...prev, camera: next }));
	}
	function move(cmd: Command) {
		changeCamera(adjust(camera, cmd));
	}
	function zoomSelection() {
		const el = document.getElementById("field");
		if (el)
			changeCamera(focus(camera, parcels, el.clientWidth, el.clientHeight));
	}
	useEffect(() => {
		let stale = false;
		setError("");
		activeQuery.current = activeQuery.current.then(async () => {
			if (stale) return;
			await invoke<View>("query", { serial, request: q }).then(
				(next) => {
					if (stale) return;
					if (autoScroll.current && next.rank !== null) {
						const rank = Number(next.rank);
						if (rank < q.offset || rank >= q.offset + q.limit) {
							setPlace((prev) => ({
								...prev,
								q: { ...prev.q, offset: Math.floor(rank / q.limit) * q.limit },
							}));
							return;
						}
					}
					setView(next);
				},
				(err) => {
					if (!stale) setError(String(err));
				},
			);
		});
		return () => {
			stale = true;
		};
	}, [serial, q]);
	useEffect(() => {
		if (!view) return;
		if (autoScroll.current)
			rows.current
				?.querySelector(".active")
				?.scrollIntoView({ block: "nearest" });
		autoScroll.current = false;
		if (scopes.current) scopes.current.scrollLeft = scopes.current.scrollWidth;
	}, [view]);
	useEffect(() => {
		if (text === q.search) return;
		const timer = setTimeout(() => filter({ search: text }), 180);
		return () => clearTimeout(timer);
	});
	function filter(edit: Partial<Query>) {
		const now = { ...q, ...edit };
		patch({
			...edit,
			tab: matches(now) ? "search" : "files",
			offset: 0,
			sort: "size",
			descending: true,
			selected: null,
		});
		hide(false);
	}
	function clear() {
		setText("");
		filter(blank);
		expand(false);
	}
	function jump(next: Place) {
		setText(next.q.search);
		setPlace(next);
		showPreview(undefined);
	}
	function travel(back: boolean) {
		const { past, future } = history;
		const prev = back ? past.at(-1) : future.at(-1);
		if (!prev) return;
		setHistory(
			back
				? { past: past.slice(0, -1), future: [...future, place] }
				: { past: [...past, place], future: future.slice(0, -1) },
		);
		jump(prev);
	}
	function enter(id: number, via?: Item) {
		if (!view) return;
		const n =
			via ??
			items.get(id) ??
			(view.selected?.id === id ? view.selected : undefined);
		const cluster =
			n && "group" in n && (n as Tile).group ? (n as Tile) : undefined;
		const dest =
			cluster || n?.kind === "file" || n?.kind === "skipped" ? n?.parent : id;
		if (dest == null) return;
		if (dest === q.scope && !cluster) {
			if (n) select(n);
			return;
		}
		const highlighted = view.selected;
		const below =
			n &&
			highlighted &&
			n.path !== highlighted.path &&
			(highlighted.path.startsWith(n.path + "/") ||
				highlighted.path.startsWith(n.path + "\\"));
		const keep =
			n?.kind === "file" ? n.id : below && !cluster ? highlighted.id : null;
		const offset = Number(cluster?.groupOffset ?? 0);
		setHistory({ past: [...history.past.slice(-99), place], future: [] });
		jump({
			camera: {
				...initialCamera(),
				angle: camera.angle,
				pitch: camera.pitch,
				flat: camera.flat,
			},
			q: {
				...defaults,
				scope: dest,
				metric: q.metric,
				selected: keep,
				tab: cluster ? "entries" : "files",
				offset,
			},
		});
		if (cluster) hide(false);
	}
	function up() {
		if (scope?.parent != null) enter(scope.parent);
	}
	function select(n: Item, fromMap = false) {
		showPreview(undefined);
		if (fromMap) hide(false);
		const g = n as Tile;
		if (g.group) {
			setPlace({ ...place, group: g.id, q: { ...q, selected: g.parent } });
			return;
		}
		autoScroll.current = fromMap;
		patch({
			selected: n.id,
			...(fromMap && !filtered && n.kind === "file"
				? { tab: "files" as const, sort: "size" as const, descending: true }
				: {}),
		});
	}
	function switchTab(tab: Tab) {
		hide(false);
		patch({
			tab,
			offset: 0,
			sort: "size",
			descending: true,
			selected: view?.selected?.id ?? null,
		});
	}
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (document.querySelector("dialog[open]")) return;
			const k = e.key.toLowerCase();
			if (e.ctrlKey && k === "f") {
				e.preventDefault();
				search.current?.focus();
				return;
			}
			if (e.ctrlKey && k === "r") {
				e.preventDefault();
				props.rescan(place);
				return;
			}
			if (e.ctrlKey && k === "o") {
				e.preventDefault();
				props.home();
				return;
			}
			if (e.ctrlKey && k === "enter") {
				e.preventDefault();
				document
					.querySelector<HTMLButtonElement>(
						'#inspect .cap button:first-child[aria-label*="Reveal"],#inspect .cap button[aria-label*="file manager"]',
					)
					?.click();
				return;
			}
			if (e.key === "Escape") {
				clear();
				search.current?.blur();
				return;
			}
			if (
				e.target instanceof HTMLInputElement ||
				e.target instanceof HTMLSelectElement ||
				e.ctrlKey ||
				e.metaKey
			)
				return;
			if (e.altKey) {
				if (k === "arrowup") up();
				else if (k === "arrowleft" || k === "arrowright")
					travel(k === "arrowleft");
				else return;
			} else if (
				k.startsWith("arrow") &&
				document.activeElement?.id === "map"
			) {
				const dir = k.slice(5) as "left" | "right" | "up" | "down";
				if (e.shiftKey) {
					if (!flat) move(dir);
				} else
					changeCamera({
						...camera,
						x: camera.x + (dir === "left" ? -32 : dir === "right" ? 32 : 0),
						y: camera.y + (dir === "up" ? -32 : dir === "down" ? 32 : 0),
					});
			} else if (k === "f") move("flat");
			else if (k === "3" && !fallback) move("3d");
			else if (k === "0") move("reset");
			else if (k === "+" || k === "=") move("in");
			else if (k === "-") move("out");
			else if (k === "z") zoomSelection();
			else return;
			e.preventDefault();
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	});
	useEffect(() => {
		document.documentElement.dataset.theme = theme;
	}, [theme]);
	const total = Number(view?.total ?? 0);
	const page = (offset: number) => {
		patch({ offset });
		if (rows.current) rows.current.scrollTop = 0;
	};
	const cameraButton = (
		label: string,
		cmd: Command,
		icon: ReactNode,
		disabled = false,
	) => (
		<button
			type="button"
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={() => move(cmd)}
		>
			{icon}
		</button>
	);
	const partial = view?.cancelled || scope?.skipped !== "0";
	const showSize = (n: Item) => format(measured(n, q.metric));
	return (
		<>
			<header>
				{props.title}
				<div className="row appbar">
					<div className="search">
						<Search />
						<input
							ref={search}
							aria-label="Search names and paths"
							placeholder="Search names and paths"
							value={text}
							onChange={(e) => setText(e.target.value)}
							maxLength={512}
						/>
						{(filtered || text) && (
							<button
								type="button"
								title="Clear filters"
								aria-label="Clear filters"
								onClick={clear}
							>
								<X />
							</button>
						)}
						<button
							type="button"
							title="Filters"
							aria-label="Filters"
							aria-expanded={advanced}
							onClick={() => expand(!advanced)}
						>
							<SlidersHorizontal />
						</button>
					</div>
					<select
						aria-label="Size metric"
						value={q.metric}
						onChange={(e) =>
							patch({
								metric: e.target.value as Query["metric"],
								offset: 0,
								selected: view?.selected?.id ?? null,
							})
						}
					>
						<option value="allocated">On disk</option>
						<option value="logical">Logical size</option>
					</select>
					<button type="button" title="Drives and folders" onClick={props.home}>
						<FolderOpen />
						<span>Locations</span>
					</button>
					<button
						type="button"
						title="Rescan"
						aria-label="Rescan"
						onClick={() => props.rescan(place)}
					>
						<RefreshCw />
						<span>Rescan</span>
					</button>
					<select
						title="Theme"
						aria-label="Theme"
						value={theme}
						onChange={(e) => setTheme(e.target.value)}
					>
						{["system", "dark", "light", "contrast"].map((t) => (
							<option key={t} value={t}>
								{t[0].toUpperCase() + t.slice(1)}
							</option>
						))}
					</select>
					<button
						type="button"
						aria-label="Toggle rankings"
						title="Toggle rankings"
						aria-expanded={!hidden}
						onClick={() => hide(!hidden)}
					>
						<PanelRight />
					</button>
				</div>
			</header>
			{advanced && (
				<div className="filters row">
					<label>
						Type{" "}
						<select
							value={q.kind}
							onChange={(e) => filter({ kind: e.target.value })}
						>
							<option value="">Any</option>
							<option value="file">File</option>
							<option value="folder">Folder</option>
							<option value="skipped">Skipped</option>
						</select>
					</label>
					<label>
						Extension{" "}
						<input
							placeholder=".mp4"
							value={q.extension}
							maxLength={60}
							onChange={(e) => filter({ extension: e.target.value })}
						/>
					</label>
					<label>
						Minimum bytes{" "}
						<input
							inputMode="numeric"
							value={q.min}
							onChange={(e) =>
								filter({ min: e.target.value.replace(/\D/g, "").slice(0, 30) })
							}
						/>
					</label>
					<button type="button" onClick={clear}>
						Clear filters
					</button>
				</div>
			)}
			{error ? (
				<main className="welcome">
					<div role="alert">
						{error}
						<button type="button" onClick={clear}>
							Reset filters
						</button>
						<button type="button" onClick={() => props.rescan()}>
							Rescan
						</button>
					</div>
				</main>
			) : !view || !scope ? (
				<main className="welcome">Preparing map…</main>
			) : (
				<main className={hidden ? "results full" : "results"}>
					<section aria-label="Storage map">
						<div className="title">
							<div className="location">
								<div className="row nav">
									<button
										type="button"
										aria-label="Back"
										title="Back"
										disabled={!history.past.length}
										onClick={() => travel(true)}
									>
										<ArrowLeft />
									</button>
									<button
										type="button"
										aria-label="Forward"
										title="Forward"
										disabled={!history.future.length}
										onClick={() => travel(false)}
									>
										<ArrowRight />
									</button>
									<button
										type="button"
										aria-label="Up"
										title="Up"
										disabled={scope.parent === null}
										onClick={up}
									>
										<ArrowUp />
									</button>
									<nav className="crumbs" ref={scopes} aria-label="Folders">
										{view.crumbs.map((n) => (
											<button
												type="button"
												key={n.id}
												title={n.path}
												onClick={() => enter(n.id)}
											>
												{n.id === scope.id && <Folder />}
												<bdi>{n.name}</bdi>
												{n.id !== scope.id && <ChevronRight />}
											</button>
										))}
									</nav>
								</div>
								<div className="totals" title={exact(scope.bytes)}>
									<span>
										<strong>{format(scope.bytes)}</strong>{" "}
										{q.metric === "allocated" ? "on disk" : "logical"}
									</span>
									<i />
									{count(scope.count)} {scope.count === "1" ? "file" : "files"}
									<i />
									{partial ? (
										<button
											type="button"
											className="warning"
											onClick={() => switchTab("skipped")}
										>
											{view.cancelled ? "Cancelled · " : ""}Partial ·{" "}
											{count(scope.skipped)} skipped
										</button>
									) : (
										<span>Complete</span>
									)}
									{filtered && (
										<span className="matched">
											{format(view.matched)} matched
										</span>
									)}
								</div>
							</div>
							<div className="row camera">
								<div className="switch">
									<button
										type="button"
										aria-label="3D"
										aria-pressed={!flat}
										disabled={fallback}
										onClick={() => move("3d")}
									>
										<Box />
										3D
									</button>
									<button
										type="button"
										aria-label="Flat"
										aria-pressed={flat}
										onClick={() => move("flat")}
									>
										<PanelsTopLeft />
										Flat
									</button>
								</div>
								<div className="tools">
									{cameraButton("Rotate left", "left", <RotateCcw />, flat)}
									{cameraButton("Rotate right", "right", <RotateCw />, flat)}
									{cameraButton("Tilt up", "up", <ChevronUp />, flat)}
									{cameraButton("Tilt down", "down", <ChevronDown />, flat)}
									<b />
									{cameraButton("Reset camera", "reset", <Scan />)}
								</div>
							</div>
						</div>
						<Terrain
							parcels={parcels}
							scope={scope.name}
							camera={camera}
							selectedId={selected?.id}
							onCamera={changeCamera}
							fallback={fallback}
							onFallback={() => {
								setFallback(true);
								move("flat");
								notify("3D unavailable. Using the software Flat map.");
							}}
							onSelect={(id) => {
								const n = items.get(id);
								if (n) select(n, true);
							}}
							onEnter={(id) => enter(id)}
						>
							{!parcels.length && (
								<div className="nomap">
									No measured area in this folder.
									<br />
									Open All entries for empty or skipped items.
								</div>
							)}
							<div className="tools fieldtools">
								<button
									type="button"
									aria-label="Zoom to selection"
									title="Zoom to selection"
									onClick={zoomSelection}
									disabled={!parcels.some((n) => n.active)}
								>
									<Focus />
								</button>
								{cameraButton("Fit", "fit", <Maximize />)}
								<b />
								{cameraButton("Zoom out", "out", <Minus />, camera.zoom <= 0.6)}
								{cameraButton("Zoom in", "in", <Plus />, camera.zoom >= 4)}
							</div>
						</Terrain>
						<div className="hint">
							<span>
								{fallback ? "Software Flat · " : ""}Click to inspect ·
								Double-click to explore · Drag to pan ·{" "}
								{fallback ? "" : "Hold the wheel and drag to rotate · "}Scroll
								to zoom
							</span>
							<span>
								Area ={" "}
								{q.metric === "allocated" ? "size on disk" : "logical size"}
							</span>
						</div>
						<nav id="legend" aria-label="Explore folders">
							{view.legend.map((n) => (
								<button
									type="button"
									key={n.id}
									title={n.path + " · " + exact(n.bytes)}
									onClick={() => enter(n.id, n)}
								>
									<i style={{ background: color(n.color) }} />
									<bdi>{n.name}</bdi>{" "}
									<b>
										{format(n.bytes)} · {percent(n.bytes, scope.bytes)}
									</b>
								</button>
							))}
							{view.legend.length === 16 && (
								<button type="button" onClick={() => switchTab("folders")}>
									All folders
								</button>
							)}
							{!view.legend.length && scope.parent !== null && (
								<button type="button" onClick={up}>
									<ArrowLeft />
									Up to {view.crumbs.at(-2)?.name}
								</button>
							)}
						</nav>
					</section>
					{!hidden && (
						<aside aria-label="Rankings and details">
							<div className="tabs">
								{tabs.map(([tab, label]) => (
									<button
										type="button"
										key={tab}
										aria-pressed={q.tab === tab}
										onClick={() => switchTab(tab)}
									>
										{label}
									</button>
								))}
							</div>
							{filtered && (
								<button
									type="button"
									className="matches"
									onClick={() => switchTab("search")}
								>
									{count(view.matchedCount)} matches · {format(view.matched)} ·
									Show all
								</button>
							)}
							{q.tab === "skipped" && (
								<div className="reasons">
									{Object.entries(view.reasons).map(([why, num]) => (
										<div key={why}>
											{why} · {count(num)}
										</div>
									))}
								</div>
							)}
							<div id="context">
								{q.tab === "entries" ? (
									<div className="row">
										<select
											aria-label="Sort entries"
											value={q.sort}
											onChange={(e) =>
												patch({
													sort: e.target.value as Query["sort"],
													offset: 0,
												})
											}
										>
											<option value="size">Size</option>
											<option value="name">Name</option>
											<option value="modified">Modified</option>
										</select>
										<button
											type="button"
											title="Reverse order"
											aria-label="Reverse order"
											onClick={() =>
												patch({ descending: !q.descending, offset: 0 })
											}
										>
											{q.descending ? <ArrowDown /> : <ArrowUp />}
										</button>
									</div>
								) : (
									<span>
										{q.tab === "files"
											? "Across all subfolders"
											: q.tab === "folders"
												? "Direct files · " + format(view.direct)
												: q.tab === "skipped"
													? "Skipped paths"
													: "Matching entries"}
									</span>
								)}
								<span>
									{count(view.total)}{" "}
									{q.tab === "files"
										? view.total === "1"
											? "file"
											: "files"
										: q.tab === "folders"
											? view.total === "1"
												? "folder"
												: "folders"
											: "items"}
								</span>
							</div>
							<div id="rank" ref={rows} key={q.scope + "-" + q.tab}>
								{view.rows.map((n) => {
									const Icon = fileIcon(n);
									const sub =
										n.reason ||
										(n.kind === "folder" && q.tab !== "search"
											? count(n.count) + (n.count === "1" ? " file" : " files")
											: n.relative
													.slice(0, -n.name.length)
													.replace(/[\\/]$/, "")
													.replaceAll("\\", " / ")
													.replaceAll(/(?<! )\//g, " / ") || scope.name);
									return (
										<button
											type="button"
											key={n.id}
											className={n.id === selected?.id ? "active" : ""}
											title={n.path + " · " + exact(measured(n, q.metric))}
											onClick={() => select(n)}
											onDoubleClick={() => enter(n.id, n)}
											onFocus={() => showPreview(n)}
											onBlur={() => showPreview(undefined)}
											onMouseEnter={() => showPreview(n)}
											onMouseLeave={() => showPreview(undefined)}
											onKeyDown={(e) => {
												if (e.key === "Enter" && !e.ctrlKey) {
													e.preventDefault();
													enter(n.id, n);
												}
											}}
										>
											<span
												className="fileicon"
												style={{ color: color(n.color) }}
											>
												<Icon />
											</span>
											<span>
												<strong dir="auto">{n.name}</strong>
												<small dir="auto">{sub}</small>
											</span>
											<span className="num">
												{showSize(n)}
												<small>
													{measured(n, q.metric) === null
														? "—"
														: percent(n.bytes, scope.bytes)}
												</small>
											</span>
										</button>
									);
								})}
								{!total && (
									<p>
										{filtered
											? "No matches. Try clearing the filters."
											: q.tab === "folders"
												? "No subfolders. See All entries for files."
												: q.tab === "skipped"
													? "No skipped paths recorded."
													: "No items in this view."}
									</p>
								)}
							</div>
							{(total > q.limit || q.offset > 0) && (
								<div className="pager">
									<button
										type="button"
										aria-label="Previous page"
										disabled={!q.offset}
										onClick={() => page(Math.max(0, q.offset - q.limit))}
									>
										<ArrowLeft />
									</button>
									<small>
										{q.offset + 1}–{Math.min(q.offset + q.limit, total)} of{" "}
										{count(view.total)}
									</small>
									<button
										type="button"
										aria-label="Next page"
										disabled={q.offset + q.limit >= total}
										onClick={() => page(q.offset + q.limit)}
									>
										<ArrowRight />
									</button>
								</div>
							)}
							{preview && preview.id !== selected?.id && (
								<div className="preview">
									{preview.path} · {exact(measured(preview, q.metric))}
								</div>
							)}
							<Inspector
								{...props}
								view={view}
								metric={q.metric}
								group={group}
								enter={enter}
								up={up}
							/>
						</aside>
					)}
				</main>
			)}
		</>
	);
}
