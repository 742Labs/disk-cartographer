import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
	FolderOpen,
	FolderSearch,
	Info,
	Copy,
	Trash2,
	ExternalLink,
	X,
	Folder,
	ArrowLeft,
	List,
} from "lucide-react";
import {
	type Item,
	type Tile,
	type View,
	type Metric,
	type Volume,
	format,
	count,
	percent,
	color,
	exact,
	ratio,
	measured,
} from "./model";

interface Props {
	serial: number;
	view: View;
	metric: Metric;
	windows: boolean;
	drive?: Volume;
	group?: Tile;
	enter: (id: number) => void;
	up: () => void;
	notify: (s: string) => void;
	rescan: () => void;
}

export function Inspector({
	serial,
	view,
	metric,
	windows,
	drive,
	group,
	enter,
	up,
	notify,
	rescan,
}: Props) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [blocked, setBlocked] = useState("Checking availability…");
	const [acting, setActing] = useState(false);
	const n: Item = group ?? view.selected ?? view.scope,
		scope = view.scope;
	const folder = n.kind === "folder";
	const amount = measured(n, metric);
	const target = group ? n.id : folder ? n.id : n.parent;
	const reveal = windows ? "Reveal in Explorer" : "Show in file manager";
	const trash = windows ? "Move to Recycle Bin" : "Move to Trash";
	const args = { serial, id: n.id };
	useEffect(() => {
		let alive = true;
		setBlocked("Checking availability…");
		if (!group)
			invoke("eligibility", { serial, id: n.id }).then(
				() => {
					if (alive) setBlocked("");
				},
				(e) => {
					if (alive) setBlocked(String(e));
				},
			);
		return () => {
			alive = false;
		};
	}, [serial, n.id, group]);
	async function act(action: string) {
		setActing(true);
		try {
			if (action === "copy") {
				await invoke("copy_path", args);
				notify("Full path copied.");
				return;
			}
			const out = await invoke<{ message: string; refresh: boolean }>(
				"file_action",
				{ ...args, action },
			);
			notify(out.message);
			if (out.refresh) {
				dialog.current?.close();
				rescan();
			}
		} catch (e) {
			dialog.current?.close();
			notify(String(e));
		} finally {
			setActing(false);
		}
	}
	return (
		<div id="inspect" aria-live="polite">
			<div className="cap">
				{group
					? "Grouped entries"
					: folder
						? "Folder · " +
							count(n.count) +
							(n.count === "1" ? " file" : " files")
						: n.kind === "file"
							? "Selected file"
							: "Skipped item"}
				<div className="row">
					{!group && (
						<>
							<button
								type="button"
								title={reveal}
								aria-label={reveal}
								disabled={acting || n.kind === "skipped"}
								onClick={() => act("reveal")}
							>
								<FolderSearch />
							</button>
							<button
								type="button"
								aria-label="Copy full path"
								title="Copy full path"
								onClick={() => act("copy")}
							>
								<Copy />
							</button>
						</>
					)}
					<button
						type="button"
						title="Properties and actions"
						aria-label="Properties and actions"
						onClick={() => dialog.current?.showModal()}
					>
						<Info />
					</button>
				</div>
			</div>
			<h2 dir="auto">{n.name}</h2>
			<p title={n.path} dir="auto">
				{n.path.split(/(?<=[\\/])/).map((part, i, all) => (
					<span key={all.slice(0, i + 1).join("")}>
						{part}
						<wbr />
					</span>
				))}
			</p>
			{(n.reason || n.alias) && (
				<small>
					{n.reason || "Hard link · Allocation counted at " + n.alias}
				</small>
			)}
			<div className="metric">
				<strong title={exact(amount)}>{format(amount)}</strong>
				<small>
					{amount === null
						? "Unmeasured"
						: percent(amount, scope.bytes) + " of " + scope.name}
				</small>
			</div>
			<div className="track">
				<div
					style={{
						background: color(n.color),
						width: 100 * ratio(n.bytes, scope.bytes) + "%",
					}}
				/>
			</div>
			{target !== null && target !== scope.id ? (
				<button type="button" className="cta" onClick={() => enter(target)}>
					{group ? <List /> : <Folder />}
					{group
						? "List grouped entries"
						: folder
							? "Explore this folder"
							: "Go to containing folder"}
				</button>
			) : scope.parent !== null ? (
				<button type="button" className="cta" onClick={up}>
					<ArrowLeft />
					Up to {view.crumbs.at(-2)?.name}
				</button>
			) : (
				!group && (
					<button
						type="button"
						className="cta"
						disabled={acting || n.kind === "skipped"}
						onClick={() => act("reveal")}
					>
						<FolderSearch />
						{reveal}
					</button>
				)
			)}
			<dialog ref={dialog} aria-label="Properties and actions">
				<div className="sectionhead">
					<h2>{n.name}</h2>
					<button
						type="button"
						aria-label="Close"
						onClick={() => dialog.current?.close()}
					>
						<X />
					</button>
				</div>
				<p>{n.path}</p>
				<dl>
					<dt>
						{metric === "allocated" ? "Attributed on disk" : "Logical total"}
					</dt>
					<dd>{exact(amount)}</dd>
					{!group && (
						<>
							<dt>{folder ? "Folder allocation" : "Reported allocation"}</dt>
							<dd>{exact(n.allocated)}</dd>
							<dt>Logical length</dt>
							<dd>{exact(n.logical)}</dd>
							<dt>Modified</dt>
							<dd>
								{n.modified
									? new Date(Number(n.modified)).toLocaleString()
									: "Unknown"}
							</dd>
							<dt>Identity</dt>
							<dd>{n.identity ?? "Unknown"}</dd>
							{n.kind === "file" && (
								<>
									<dt>Hard links</dt>
									<dd>{n.links}</dd>
								</>
							)}
							<dt>Coverage</dt>
							<dd>
								{n.reason ||
									(view.cancelled
										? "Cancelled"
										: n.skipped === "0"
											? "Measured"
											: count(n.skipped) + " skipped")}
							</dd>
						</>
					)}
				</dl>
				{n.alias && (
					<p>
						Shared allocation is attributed once at {n.alias}. Logical size
						counts each name.
					</p>
				)}
				<p>
					Disk area counts measured files once per identity. Links, compression
					and shared blocks can change how much space you recover.
				</p>
				{drive && (
					<p>
						The drive reports {format(drive.used)} used. The scan measured{" "}
						{format(view.crumbs[0].allocated)}. Permissions, filesystem
						metadata, snapshots and excluded paths can explain differences.
					</p>
				)}
				{!group && (
					<>
						<div className="actions row">
							<button
								type="button"
								disabled={acting || n.kind === "skipped"}
								onClick={() => act("reveal")}
							>
								<FolderSearch />
								{reveal}
							</button>
							<button
								type="button"
								disabled={acting}
								onClick={() => act("copy")}
							>
								<Copy />
								Copy full path
							</button>
							<button
								type="button"
								disabled={acting || n.kind === "skipped"}
								onClick={() => act("openFolder")}
							>
								<FolderOpen />
								Open folder
							</button>
							{n.kind === "file" && (
								<button
									type="button"
									disabled={acting}
									onClick={() => act("open")}
								>
									<ExternalLink />
									Open with default app
								</button>
							)}
							<button
								type="button"
								disabled={acting || !!blocked}
								title={blocked}
								onClick={() => act("trash")}
							>
								<Trash2 />
								{trash}…
							</button>
						</div>
						<small>
							{blocked ||
								"You’ll be asked to confirm. There is no permanent delete option."}
						</small>
					</>
				)}
			</dialog>
		</div>
	);
}
