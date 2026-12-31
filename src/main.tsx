import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { invoke, Channel } from "@tauri-apps/api/core";
import {
	HardDrive,
	FolderOpen,
	Files,
	RefreshCw,
	ChevronRight,
	ShieldCheck,
	X,
	LoaderCircle,
} from "lucide-react";
import {
	type Volume,
	type Progress,
	count,
	ratio,
	format,
	exact,
} from "./model";
import { Explorer, type Place } from "./Explorer";
import mark from "../src-tauri/icons/mark.svg";
import "./style.css";

interface Choices {
	drives: Volume[];
	documents: boolean;
	windows: boolean;
}
function App() {
	const [choices, setChoices] = useState<Choices>();
	const [running, setRunning] = useState(false),
		[busy, setBusy] = useState(false);
	const [serial, setSerial] = useState(0),
		[ready, setReady] = useState(false);
	const [progress, setProgress] = useState<Progress>(),
		[stopping, setStopping] = useState(false);
	const [error, setError] = useState(""),
		[notice, setNotice] = useState("");
	const [drive, setDrive] = useState<Volume>();
	const latest = useRef(0);
	const [initial, setInitial] = useState<Place>();
	function refresh() {
		setBusy(true);
		setError("");
		invoke<Choices>("choices")
			.then(setChoices)
			.catch((e) => setError(String(e)))
			.finally(() => setBusy(false));
	}
	useEffect(refresh, []);
	useEffect(() => {
		if (notice) {
			const id = setTimeout(() => setNotice(""), 8000);
			return () => clearTimeout(id);
		}
	}, [notice]);
	async function start(source: string, restore?: Place) {
		setError("");
		setBusy(true);
		try {
			const next = await invoke<number | null>("begin", {
				source,
				previous: restore
					? [serial, restore.q.scope, restore.q.selected]
					: null,
			});
			if (!next) return;
			latest.current = next;
			if (source !== "rescan")
				setDrive(choices?.drives.find((v) => v.id === source));
			else if (drive)
				void invoke<Choices>("choices")
					.then((c) => {
						setChoices(c);
						setDrive(c.drives.find((v) => v.id === drive.id));
					})
					.catch(() => setDrive(undefined));
			setSerial(next);
			setReady(false);
			setProgress(undefined);
			setStopping(false);
			setRunning(true);
			const channel = new Channel<Progress>();
			channel.onmessage = (p) => {
				if (latest.current === next) setProgress(p);
			};
			const resume = await invoke<[number, number | null] | null>("scan", {
				serial: next,
				progress: channel,
			});
			if (latest.current === next) {
				setInitial(
					resume && restore
						? {
								camera: restore.camera,
								q: {
									...restore.q,
									offset: 0,
									scope: resume[0],
									selected: resume[1],
								},
							}
						: undefined,
				);
				setReady(true);
			}
		} catch (e) {
			setError(String(e));
		} finally {
			setRunning(false);
			setBusy(false);
		}
	}
	useEffect(() => {
		function shortcuts(e: KeyboardEvent) {
			if (!ready && !busy && e.ctrlKey && e.key.toLowerCase() === "o") {
				e.preventDefault();
				void start("folder");
			}
		}
		window.addEventListener("keydown", shortcuts);
		return () => window.removeEventListener("keydown", shortcuts);
	});
	const home = () => {
		setReady(false);
		setError("");
		refresh();
	};
	const title = (
		<div className="brand">
			<img width={33} height={33} src={mark} alt="" />
			Disk Cartographer<span>742 LABS</span>
		</div>
	);
	return (
		<>
			{ready ? (
				<Explorer
					key={serial}
					{...{ title, serial, home, drive }}
					windows={choices?.windows ?? false}
					notify={setNotice}
					initial={initial}
					rescan={(place) => start("rescan", place)}
				/>
			) : (
				<>
					<header>{title}</header>
					<main className="welcome">
						{running ? (
							<div className="choose scanning">
								<LoaderCircle className="spin" size={32} />
								<h1>{stopping ? "Stopping scan…" : "Mapping storage…"}</h1>
								<p>
									Reading file information locally. Cancelling keeps a partial
									map.
								</p>
								{progress && (
									<div className="stats" aria-live="polite">
										<strong>{format(progress.bytes)} on disk</strong>
										<span>{count(progress.files)} files</span>
										<span>{count(progress.folders)} folders</span>
										<span>{count(progress.skipped)} skipped</span>
										<span>
											{Math.floor(Number(progress.elapsedMs) / 1000)} s
										</span>
									</div>
								)}
								<button
									type="button"
									className="cta"
									disabled={stopping}
									onClick={() => {
										setStopping(true);
										invoke("cancel", { serial }).catch((e) => {
											setStopping(false);
											setNotice(String(e));
										});
									}}
								>
									Cancel
								</button>
							</div>
						) : (
							<div className="choose">
								<h1>What’s taking up space?</h1>
								<p>
									Choose a folder or drive to explore its files on a 3D map.
								</p>
								<div className="row actions">
									<button
										type="button"
										className="primary"
										disabled={busy}
										onClick={() => start("folder")}
									>
										<FolderOpen />
										Choose folder
									</button>
									{choices?.documents && (
										<button
											type="button"
											disabled={busy}
											onClick={() => start("documents")}
										>
											<Files />
											Documents
										</button>
									)}
								</div>
								{error && (
									<div role="alert">
										{error}
										{serial > 0 && (
											<button type="button" onClick={() => start("rescan")}>
												Retry scan
											</button>
										)}
									</div>
								)}
								<div className="sectionhead">
									<h2>Local drives</h2>
									<button
										type="button"
										title="Refresh drives"
										disabled={busy}
										onClick={refresh}
									>
										<RefreshCw /> Refresh
									</button>
								</div>
								{!choices?.drives.length && (
									<p>
										{busy
											? "Looking for drives…"
											: "No local drives available. Try choosing a folder."}
									</p>
								)}
								{choices?.drives.map((v) => (
									<div key={v.id} className="drive">
										<HardDrive size={27} />
										<div>
											<strong>{v.name}</strong> <small>{v.path}</small>
											<div className="track" title={exact(v.used) + " used"}>
												<div
													style={{
														width:
															100 * ratio(v.used ?? "0", v.capacity ?? "0") +
															"%",
													}}
												/>
											</div>
											<small>
												{v.unavailable ||
													format(v.used) +
														" used · " +
														format(v.free) +
														" free of " +
														format(v.capacity)}
											</small>
										</div>
										<button
											type="button"
											disabled={!!v.unavailable || busy}
											onClick={() => start(v.id)}
										>
											Scan drive
											<ChevronRight />
										</button>
									</div>
								))}
							</div>
						)}
					</main>
				</>
			)}
			<footer>
				<span className="row">
					<ShieldCheck />
					Local scan · File contents stay private
				</span>
				<span>
					742 Labs &nbsp; · &nbsp; Decimal units &nbsp; · &nbsp; v0.1.0
				</span>
			</footer>
			{notice && (
				<div role="status" className="toast">
					{notice}
					<button
						type="button"
						aria-label="Dismiss"
						onClick={() => setNotice("")}
					>
						<X />
					</button>
				</div>
			)}
		</>
	);
}
createRoot(document.getElementById("root")!).render(<App />);
