import { Editor } from "@pierre/diffs/edit";
import { EditProvider, File, MultiFileDiff } from "@pierre/diffs/react";
import type { EditorFactory } from "@pierre/diffs/react";
import type { ContextMenuItem, ContextMenuOpenContext } from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import {
	HotkeysProvider,
	useFormatForAria,
	useFormatForDisplay,
	useHotkey,
} from "@tanstack/react-hotkeys";
import { Terminal } from "@wterm/react";
import type { WTerm } from "@wterm/react";
import { Effect, Exit, ManagedRuntime, Scope } from "effect";
import {
	FileCode,
	FilePlus,
	FileText,
	FolderTree,
	GitCompare,
	Pencil,
	PencilOff,
	RotateCcw,
	Search,
	SearchX,
	SquareTerminal,
	Trash2,
	X,
} from "lucide-react";

import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/design/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/design/tabs";
import { HotkeyScope } from "@/features/hotkeys";
import { workspaceChanges, workspaceTreePaths } from "./changes";
import { greeting, prompt } from "./greeting";
import { justBashRuntime, normalizeWorkspacePath } from "./just-bash";
import { PlaygroundError, PlaygroundRuntime } from "./runtime";
import type { Files } from "./runtime";
import { starterFiles } from "./starter";
import { makeTerminalSession } from "./terminal-session";
import type { TerminalSession } from "./terminal-session";

const defaultPath = "migrate.sh";

// Keep the editor on the site's dark code surface, hide the duplicate filename header,
// and reuse rendered tokens when switching into edit mode.
const editableOptions = {
	useTokenTransformer: true,
	disableFileHeader: true,
	themeType: "dark" as const,
	unsafeCSS:
		":host, [data-diffs], [data-file] { --diffs-bg: var(--code); --diffs-dark-bg: var(--code); --diffs-light-bg: var(--code); }",
};

const createEditor: EditorFactory<undefined, undefined> = (type, options, editStateKey) =>
	new Editor(type, options, editStateKey);

const readFiles = Effect.gen(function* () {
	const playground = yield* PlaygroundRuntime;
	return yield* playground.files;
});

const writeFile = (path: string, contents: string) =>
	Effect.gen(function* () {
		const playground = yield* PlaygroundRuntime;
		yield* playground.writeFile(path, contents);
	});

const renamePath = (from: string, to: string) =>
	Effect.gen(function* () {
		const playground = yield* PlaygroundRuntime;
		yield* playground.renamePath(from, to);
	});

const removePath = (path: string) =>
	Effect.gen(function* () {
		const playground = yield* PlaygroundRuntime;
		yield* playground.removePath(path);
	});

function treePaths(files: Files): string[] {
	return workspaceTreePaths(starterFiles, files);
}

/** The message of a rejected workspace operation, such as a path that already exists. */
function messageOf(error: unknown, fallback: string): string {
	return error instanceof PlaygroundError ? error.message : fallback;
}

function filterPaths(paths: readonly string[], query: string): string[] {
	const normalized = query.trim().toLowerCase();
	if (normalized === "") return [...paths];
	return paths.filter((path) => path.toLowerCase().includes(normalized));
}

type PlaygroundManagedRuntime = ManagedRuntime.ManagedRuntime<PlaygroundRuntime, never>;

type Session = {
	/** Changes on every reset, so the workspace remounts with the new runtime. */
	readonly id: number;
	readonly runtime: PlaygroundManagedRuntime;
	/** Holds the terminal session. Close it before disposing the runtime. */
	readonly scope: Scope.Closeable;
};

export function Playground() {
	const [session, setSession] = useState<Session>();
	// Bumped by the reset button to start over with a fresh workspace.
	const [generation, setGeneration] = useState(0);
	const [initialPath, setInitialPath] = useState(defaultPath);

	useEffect(() => {
		const next = {
			id: generation,
			runtime: ManagedRuntime.make(justBashRuntime(starterFiles)),
			scope: Scope.makeUnsafe(),
		};
		// The runtime is created outside React, so render reads it from state.
		// oxlint-disable-next-line react/set-state-in-effect
		setSession(next);
		return () => {
			void next.runtime
				.runPromise(Scope.close(next.scope, Exit.void))
				.finally(() => next.runtime.dispose());
		};
	}, [generation]);

	if (session === undefined) return null;

	function handleReset(currentPath: string) {
		// Stay on the active file across reset unless reset deletes it.
		setInitialPath(starterFiles.has(currentPath) ? currentPath : defaultPath);
		setGeneration((count) => count + 1);
	}

	return (
		<HotkeysProvider scope={HotkeyScope.Playground}>
			<Workspace
				key={session.id}
				initialPath={initialPath}
				runtime={session.runtime}
				scope={session.scope}
				onReset={handleReset}
			/>
		</HotkeysProvider>
	);
}

type Pane = "files" | "editor" | "terminal";

type WorkspaceProps = Omit<Session, "id"> & {
	initialPath: string;
	onReset: (currentPath: string) => void;
};

function Workspace(props: WorkspaceProps) {
	const { initialPath, runtime, scope, onReset } = props;

	const [files, setFiles] = useState<Files>(starterFiles);
	const [selectedPath, setSelectedPath] = useState(initialPath);
	const [isEditing, setIsEditing] = useState(false);
	const [isShowingChanges, setIsShowingChanges] = useState(false);
	const [pane, setPane] = useState<Pane>("terminal");
	const [filterQuery, setFilterQuery] = useState("");
	const [isCreatingFile, setIsCreatingFile] = useState(false);
	const [newFilePath, setNewFilePath] = useState("");
	const [newFileError, setNewFileError] = useState<string>();
	const [treeError, setTreeError] = useState<string>();

	const filesRef = useRef(files);
	const selectedPathRef = useRef(selectedPath);
	const filterQueryRef = useRef(filterQuery);
	const deletingPathsRef = useRef(new Set<string>());
	// True while code, not the user, updates the tree's paths and selection.
	const isSyncingTreeRef = useRef(false);
	// The open editor's unsaved contents, so a rename can save them first.
	const draftRef = useRef<{ readonly path: string; readonly contents: string }>(undefined);
	const sessionRef = useRef<TerminalSession>(null);
	const filterInputRef = useRef<HTMLInputElement>(null);
	const newFileInputRef = useRef<HTMLInputElement>(null);
	const terminalRef = useRef<WTerm>(null);

	useEffect(() => {
		filesRef.current = files;
	}, [files]);

	useEffect(() => {
		selectedPathRef.current = selectedPath;
	}, [selectedPath]);

	useEffect(() => {
		filterQueryRef.current = filterQuery;
	}, [filterQuery]);

	useEffect(() => {
		if (!isCreatingFile) return;
		const input = newFileInputRef.current;
		if (input === null) return;
		input.focus();
		input.setSelectionRange(input.value.length, input.value.length);
	}, [isCreatingFile]);

	const { model } = useFileTree({
		paths: treePaths(starterFiles),
		flattenEmptyDirectories: false,
		initialExpansion: "open",
		initialSelectedPaths: [initialPath],
		composition: {
			contextMenu: {
				enabled: true,
				triggerMode: "both",
				buttonVisibility: "always",
			},
		},
		renaming: {
			canRename: (item) => item.isFolder || filesRef.current.has(item.path),
			onRename: (event) => {
				void handleRename(event.sourcePath, event.destinationPath, event.isFolder);
			},
		},
		onSelectionChange: (paths) => {
			const [path] = paths;
			if (path === undefined || isSyncingTreeRef.current) return;
			// Clicking a folder expands or collapses it without replacing the open file.
			if (!filesRef.current.has(path) && !starterFiles.has(path)) return;
			if (path !== selectedPathRef.current) setIsEditing(false);
			selectedPathRef.current = path;
			setSelectedPath(path);
			// On narrow screens, picking a file opens it.
			setPane("editor");
		},
	});

	function selectOnly(path: string, focus: boolean) {
		for (const existing of model.getSelectedPaths()) {
			if (existing !== path) model.getItem(existing)?.deselect();
		}
		model.getItem(path)?.select();
		if (focus) model.focusPath(path);
	}

	/**
	 * Shows the files that match the filter. The selection callback ignores these updates, so
	 * the pane stays put. A filter change passes `focus: false` to keep focus in its input.
	 */
	function syncTree(nextFiles: Files, query: string, activePath: string, focus = true) {
		const visible = filterPaths(treePaths(nextFiles), query);
		if (visible.length === 0) return;
		const shown = new Set(visible);
		isSyncingTreeRef.current = true;
		try {
			model.resetPaths(visible);
			model.setGitStatus(
				workspaceChanges(starterFiles, nextFiles).filter((change) =>
					shown.has(change.path),
				),
			);
			if (shown.has(activePath)) selectOnly(activePath, focus);
		} finally {
			isSyncingTreeRef.current = false;
		}
	}

	function showFiles(next: Files, nextSelectedPath?: string, nextFilterQuery?: string) {
		filesRef.current = next;
		setFiles(next);
		const paths = treePaths(next);
		const query = nextFilterQuery ?? filterQueryRef.current;

		const active = nextSelectedPath ?? selectedPathRef.current;
		const resolved =
			next.has(active) || starterFiles.has(active) ? active : (paths[0] ?? defaultPath);
		if (resolved !== selectedPathRef.current) {
			selectedPathRef.current = resolved;
			setSelectedPath(resolved);
		}
		if (!next.has(resolved)) setIsEditing(false);
		syncTree(next, query, resolved);
	}

	function refreshFiles(nextSelectedPath?: string, nextFilterQuery?: string) {
		return runtime
			.runPromise(readFiles)
			.then((next) => showFiles(next, nextSelectedPath, nextFilterQuery));
	}

	function handleFilterChange(nextQuery: string) {
		filterQueryRef.current = nextQuery;
		setFilterQuery(nextQuery);
		syncTree(filesRef.current, nextQuery, selectedPathRef.current, false);
	}

	function handleClearFilter() {
		handleFilterChange("");
		filterInputRef.current?.focus();
	}

	function handleFilterKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "Escape" && filterQuery !== "") {
			event.preventDefault();
			handleFilterChange("");
		}
	}

	async function handleRename(sourcePath: string, destinationPath: string, isFolder: boolean) {
		const current = selectedPathRef.current;
		let nextSelected = current;
		if (!isFolder && current === sourcePath) {
			nextSelected = destinationPath;
		} else if (isFolder && current.startsWith(`${sourcePath}/`)) {
			nextSelected = `${destinationPath}${current.slice(sourcePath.length)}`;
		}
		// The editor unmounts once the path changes, so save its unsaved contents first.
		const draft = draftRef.current;
		const renamesDraft =
			draft !== undefined &&
			(isFolder ? draft.path.startsWith(`${sourcePath}/`) : draft.path === sourcePath);
		setTreeError(undefined);
		const renamed = await runtime
			.runPromise(
				Effect.gen(function* () {
					if (renamesDraft) yield* writeFile(draft.path, draft.contents);
					yield* renamePath(sourcePath, destinationPath);
				}),
			)
			.then(
				() => true,
				(error: unknown) => {
					setTreeError(messageOf(error, `Could not rename ${sourcePath}.`));
					return false;
				},
			);
		if (renamed && renamesDraft) draftRef.current = undefined;
		await refreshFiles(renamed ? nextSelected : current);
	}

	function isBeingDeleted(path: string) {
		for (const deleting of deletingPathsRef.current) {
			if (path === deleting || path.startsWith(`${deleting}/`)) return true;
		}
		return false;
	}

	function handleDelete(path: string) {
		deletingPathsRef.current.add(path);
		const active = selectedPathRef.current;
		if (active === path || active.startsWith(`${path}/`)) {
			setIsEditing(false);
		}
		setTreeError(undefined);
		void runtime
			.runPromise(removePath(path))
			.catch((error: unknown) => {
				setTreeError(messageOf(error, `Could not delete ${path}.`));
			})
			.then(() => refreshFiles())
			.finally(() => {
				deletingPathsRef.current.delete(path);
			});
	}

	function handleRestore(path: string) {
		const original = starterFiles.get(path);
		if (original === undefined) return;
		setTreeError(undefined);
		void runtime
			.runPromise(writeFile(path, original))
			.catch((error: unknown) => {
				setTreeError(messageOf(error, `Could not restore ${path}.`));
			})
			.then(() => refreshFiles(path));
	}

	function openNewFileForm(prefix = "") {
		setNewFilePath(prefix);
		setNewFileError(undefined);
		setIsCreatingFile(true);
	}

	function closeNewFileForm() {
		setIsCreatingFile(false);
		setNewFilePath("");
		setNewFileError(undefined);
	}

	function handleCreateFile(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const normalized = normalizeWorkspacePath(newFilePath);
		if (normalized === undefined) {
			setNewFileError("Enter a relative path like src/app.ts.");
			return;
		}
		if (files.has(normalized)) {
			setNewFileError("A file with that path already exists.");
			return;
		}
		if ([...files.keys()].some((path) => path.startsWith(`${normalized}/`))) {
			setNewFileError("A folder with that path already exists.");
			return;
		}
		// Clear an active filter if it would hide the file the user just created.
		const nextQuery =
			filterQueryRef.current.trim() !== "" &&
			!normalized.toLowerCase().includes(filterQueryRef.current.trim().toLowerCase())
				? ""
				: filterQueryRef.current;
		// The form stays open with the error if the workspace rejects the path.
		void runtime.runPromise(writeFile(normalized, "")).then(
			async () => {
				closeNewFileForm();
				if (nextQuery !== filterQueryRef.current) {
					filterQueryRef.current = nextQuery;
					setFilterQuery(nextQuery);
				}
				await refreshFiles(normalized, nextQuery);
				setIsShowingChanges(false);
				setIsEditing(true);
				setPane("editor");
			},
			(error: unknown) => {
				setNewFileError(messageOf(error, `Could not create ${normalized}.`));
			},
		);
	}

	function handleNewFileKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "Escape") closeNewFileForm();
	}

	function handleReady(wterm: WTerm) {
		// wterm focuses the terminal on start, and the terminal keeps every key. Blur it so
		// page hotkeys work until someone picks the terminal.
		if (
			wterm.element.contains(document.activeElement) &&
			document.activeElement instanceof HTMLElement
		) {
			document.activeElement.blur();
		}
		// The terminal measures its columns after the next layout, so wait for it before
		// picking the greeting's banner.
		requestAnimationFrame(() => requestAnimationFrame(() => startSession(wterm)));
	}

	function startSession(wterm: WTerm) {
		terminalRef.current = wterm;
		wterm.write(greeting(wterm.cols));
		sessionRef.current = runtime.runSync(
			makeTerminalSession({
				write: (text) => wterm.write(text),
				prompt,
				onExit: () => {
					void refreshFiles();
				},
			}).pipe(Scope.provide(scope)),
		);
	}

	function handleData(data: string) {
		sessionRef.current?.input(data);
	}

	function handleEditChange(path: string, contents: string) {
		draftRef.current = { path, contents };
	}

	function handleEditComplete(targetPath: string, contents: string | undefined) {
		if (draftRef.current?.path === targetPath) draftRef.current = undefined;
		if (contents === undefined) return "reject" as const;
		if (isBeingDeleted(targetPath) || !filesRef.current.has(targetPath)) {
			return "reject" as const;
		}
		if (filesRef.current.get(targetPath) === contents) return "accept" as const;
		void runtime.runPromise(writeFile(targetPath, contents)).then(() => refreshFiles());
		return "accept" as const;
	}

	function handleResetClick() {
		// Reset discards every change, so ask first when there are any.
		const draft = draftRef.current;
		const hasDraft = draft !== undefined && filesRef.current.get(draft.path) !== draft.contents;
		const hasChanges = hasDraft || workspaceChanges(starterFiles, filesRef.current).length > 0;
		if (hasChanges && !window.confirm("Reset the workspace? This discards all your changes.")) {
			return;
		}
		onReset(selectedPathRef.current);
	}

	function handlePaneChange(value: string) {
		if (value === "files" || value === "editor" || value === "terminal") setPane(value);
	}

	function renderContextMenu(item: ContextMenuItem, context: ContextMenuOpenContext) {
		const isFolder = item.kind === "directory";
		const existsInWorkspace = isFolder || files.has(item.path);
		const canRestore = !isFolder && !existsInWorkspace && starterFiles.has(item.path);

		return (
			<FileMenu label={`Actions for ${item.path}`} onClose={() => context.close()}>
				{isFolder ? (
					<button
						className={
							"flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
						}
						role={"menuitem"}
						type={"button"}
						onClick={() => {
							context.close({ restoreFocus: false });
							openNewFileForm(`${item.path}/`);
						}}
					>
						<FilePlus aria-hidden className={"size-3.5"} />
						New file
					</button>
				) : null}
				{existsInWorkspace ? (
					<>
						<button
							className={
								"flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
							}
							role={"menuitem"}
							type={"button"}
							onClick={() => {
								context.close({ restoreFocus: false });
								model.startRenaming(item.path);
							}}
						>
							<Pencil aria-hidden className={"size-3.5"} />
							Rename
						</button>
						<button
							className={
								"flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-destructive transition-colors hover:bg-accent"
							}
							role={"menuitem"}
							type={"button"}
							onClick={() => {
								context.close();
								handleDelete(item.path);
							}}
						>
							<Trash2 aria-hidden className={"size-3.5"} />
							Delete
						</button>
					</>
				) : null}
				{canRestore ? (
					<button
						className={
							"flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
						}
						role={"menuitem"}
						type={"button"}
						onClick={() => {
							context.close();
							handleRestore(item.path);
						}}
					>
						<RotateCcw aria-hidden className={"size-3.5"} />
						Restore starter file
					</button>
				) : null}
			</FileMenu>
		);
	}

	const trimmedFilter = filterQuery.trim();
	const visiblePaths = filterPaths(treePaths(files), filterQuery);
	const hasNoFilterMatches = trimmedFilter !== "" && visiblePaths.length === 0;
	const changes = workspaceChanges(starterFiles, files);

	const oldContents = starterFiles.get(selectedPath);
	const newContents = files.get(selectedPath);
	const isChanged = oldContents !== newContents;
	// An unchanged file has no diff to show.
	const showsChanges = isShowingChanges && isChanged;
	const canEdit = newContents !== undefined;

	const formatForDisplay = useFormatForDisplay();
	const formatForAria = useFormatForAria();
	/** A control label with its hotkey, such as "New file (N)". */
	const withHotkey = (label: string, hotkey: "N" | "E" | "C" | "Mod+S") =>
		`${label} (${formatForDisplay(hotkey)})`;

	useHotkey(
		"/",
		() => {
			setPane("files");
			filterInputRef.current?.focus();
		},
		{ meta: { name: "Filter files" } },
	);
	useHotkey(
		"N",
		() => {
			setPane("files");
			openNewFileForm();
		},
		{ meta: { name: "New file" } },
	);
	useHotkey(
		"E",
		() => {
			setPane("editor");
			setIsEditing(true);
		},
		{ enabled: canEdit && !isEditing, meta: { name: "Edit file" } },
	);
	// Leaving edit mode saves the file. "always" blocks the browser's save dialog on this
	// page even when the hotkey is disabled.
	useHotkey("Mod+S", () => setIsEditing(false), {
		enabled: isEditing,
		meta: { name: "Save file", description: "Saves and stops editing." },
		preventDefault: "always",
	});
	useHotkey("C", () => setIsShowingChanges(!showsChanges), {
		enabled: isChanged,
		meta: { name: "Show changes", description: "Switches between the file and its diff." },
	});
	useHotkey(
		"T",
		() => {
			setPane("terminal");
			terminalRef.current?.focus();
		},
		// wterm leaves the terminal on Escape, then Tab.
		{ meta: { name: "Focus terminal", description: "Press Escape, then Tab to leave it." } },
	);

	return (
		<Tabs className={"h-workbench gap-0"} value={pane} onValueChange={handlePaneChange}>
			<TabsList aria-label={"Panes"} className={"m-2 w-auto md:hidden"}>
				<TabsTrigger className={"flex-1"} value={"files"}>
					<FolderTree aria-hidden />
					Files
				</TabsTrigger>
				<TabsTrigger className={"flex-1"} value={"editor"}>
					<FileCode aria-hidden />
					Editor
				</TabsTrigger>
				<TabsTrigger className={"flex-1"} value={"terminal"}>
					<SquareTerminal aria-hidden />
					Terminal
				</TabsTrigger>
			</TabsList>
			<div className={"min-h-0 flex-1 border-t md:grid md:grid-workbench"}>
				{/* Panes stay mounted when hidden, so the terminal keeps its session. */}
				<TabsContent
					forceMount
					data-slot={"file-tree"}
					className={
						"flex h-full min-h-0 flex-col bg-card data-[state=inactive]:hidden md:row-span-2 md:border-e md:data-[state=inactive]:flex"
					}
					value={"files"}
				>
					<div
						className={
							"flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-card px-3"
						}
					>
						<span
							className={
								"text-xs font-medium tracking-wider text-muted-foreground uppercase"
							}
						>
							Files
						</span>
						<Button
							aria-keyshortcuts={formatForAria("N")}
							aria-label={"New file"}
							size={"icon-sm"}
							title={withHotkey("New file", "N")}
							type={"button"}
							variant={"ghost"}
							onClick={() => openNewFileForm()}
						>
							<FilePlus aria-hidden className={"size-4"} />
						</Button>
					</div>
					<div className={"shrink-0 px-3 pt-2.5 pb-1.5"}>
						<div className={"relative flex items-center"}>
							<Search
								aria-hidden
								className={
									"pointer-events-none absolute left-2.5 size-3.5 text-subtle-foreground"
								}
							/>
							<input
								ref={filterInputRef}
								aria-label={"Filter files"}
								className={
									"h-8 w-full rounded-md border bg-background py-1 pr-7 pl-8 font-mono text-xs text-foreground placeholder:text-subtle-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
								}
								placeholder={"Filter files..."}
								type={"text"}
								value={filterQuery}
								onChange={(event) => handleFilterChange(event.target.value)}
								onKeyDown={handleFilterKeyDown}
							/>
							{filterQuery !== "" ? (
								<button
									aria-label={"Clear filter"}
									className={
										"absolute right-1.5 flex size-5 items-center justify-center rounded-sm text-subtle-foreground transition-colors hover:bg-accent hover:text-foreground"
									}
									title={"Clear filter"}
									type={"button"}
									onClick={handleClearFilter}
								>
									<X aria-hidden className={"size-3.5"} />
								</button>
							) : null}
						</div>
					</div>
					{treeError !== undefined ? (
						<p
							className={"shrink-0 px-3 pb-1.5 text-xs text-destructive"}
							role={"alert"}
						>
							{treeError}
						</p>
					) : null}
					{isCreatingFile ? (
						<form
							className={"flex flex-col gap-1 border-b bg-card px-3 pb-2"}
							onSubmit={handleCreateFile}
						>
							<div className={"flex items-center gap-1"}>
								<input
									ref={newFileInputRef}
									aria-label={"New file path"}
									className={
										"h-7 min-w-0 flex-1 rounded-sm border bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
									}
									placeholder={"path/to/file.ts"}
									type={"text"}
									value={newFilePath}
									onChange={(event) => {
										setNewFilePath(event.target.value);
										if (newFileError !== undefined) setNewFileError(undefined);
									}}
									onKeyDown={handleNewFileKeyDown}
								/>
								<Button
									aria-label={"Cancel new file"}
									size={"icon-sm"}
									title={"Cancel"}
									type={"button"}
									variant={"ghost"}
									onClick={closeNewFileForm}
								>
									<X aria-hidden className={"size-3.5"} />
								</Button>
							</div>
							{newFileError !== undefined ? (
								<p className={"text-xs text-destructive"}>{newFileError}</p>
							) : null}
						</form>
					) : null}
					{hasNoFilterMatches ? (
						<div
							className={
								"flex flex-1 flex-col items-center justify-center gap-3 px-4 py-10 text-center"
							}
						>
							<div
								className={
									"flex size-10 items-center justify-center rounded-lg border bg-secondary text-subtle-foreground"
								}
							>
								<SearchX aria-hidden className={"size-4"} />
							</div>
							<div className={"flex max-w-full flex-col gap-1"}>
								<p className={"text-sm font-medium text-foreground"}>
									No matching files
								</p>
								<p className={"text-xs text-balance text-muted-foreground"}>
									Nothing matched{" "}
									<span className={"font-mono break-all text-foreground"}>
										{trimmedFilter}
									</span>
									.
								</p>
							</div>
							<Button
								size={"sm"}
								type={"button"}
								variant={"outline"}
								onClick={handleClearFilter}
							>
								Clear filter
							</Button>
						</div>
					) : null}
					<div
						data-empty={hasNoFilterMatches ? "true" : "false"}
						className={"min-h-0 flex-1 data-[empty=true]:hidden"}
					>
						<FileTree
							className={"h-full"}
							model={model}
							renderContextMenu={renderContextMenu}
						/>
					</div>
					{/* Tree rows are announced by name only, so list the changes for screen readers. */}
					<p aria-live={"polite"} className={"sr-only"}>
						{changes.length === 0
							? "No changed files."
							: `Changed files: ${changes.map((change) => `${change.path} ${change.status}`).join(", ")}.`}
					</p>
				</TabsContent>
				<TabsContent
					forceMount
					className={
						"flex h-full min-w-0 flex-col data-[state=inactive]:hidden md:data-[state=inactive]:flex"
					}
					value={"editor"}
				>
					<div
						className={
							"flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-card px-3"
						}
					>
						<span className={"truncate font-mono text-sm"}>{selectedPath}</span>
						<div className={"flex gap-1"}>
							<Button
								aria-keyshortcuts={formatForAria("C")}
								aria-label={showsChanges ? "Show file" : "Show changes"}
								aria-pressed={showsChanges}
								disabled={!isChanged}
								size={"icon-sm"}
								title={withHotkey(showsChanges ? "Show file" : "Show changes", "C")}
								type={"button"}
								variant={"ghost"}
								onClick={() => setIsShowingChanges(!showsChanges)}
							>
								{showsChanges ? (
									<FileText aria-hidden className={"size-4"} />
								) : (
									<GitCompare aria-hidden className={"size-4"} />
								)}
							</Button>
							<Button
								aria-keyshortcuts={formatForAria(isEditing ? "Mod+S" : "E")}
								aria-label={isEditing ? "Stop editing" : "Edit file"}
								aria-pressed={isEditing}
								disabled={!canEdit}
								size={"icon-sm"}
								title={
									isEditing
										? withHotkey("Stop editing", "Mod+S")
										: withHotkey("Edit file", "E")
								}
								type={"button"}
								variant={"ghost"}
								onClick={() => setIsEditing(!isEditing)}
							>
								{isEditing ? (
									<PencilOff aria-hidden className={"size-4"} />
								) : (
									<Pencil aria-hidden className={"size-4"} />
								)}
							</Button>
							<Button
								aria-label={"Reset workspace"}
								size={"icon-sm"}
								title={"Reset workspace"}
								type={"button"}
								variant={"ghost"}
								onClick={handleResetClick}
							>
								<RotateCcw aria-hidden className={"size-4"} />
							</Button>
						</div>
					</div>
					<div className={"min-h-0 flex-1 overflow-auto bg-code"}>
						<EditProvider createEditor={createEditor}>
							{showsChanges ? (
								<MultiFileDiff
									key={selectedPath}
									options={editableOptions}
									edit={isEditing}
									oldFile={{ name: selectedPath, contents: oldContents ?? "" }}
									newFile={{ name: selectedPath, contents: newContents ?? "" }}
									onEditChange={(event) =>
										handleEditChange(selectedPath, event.file.contents)
									}
									onEditComplete={(event) =>
										handleEditComplete(
											event.newFile?.name ?? selectedPath,
											event.newFile?.contents,
										)
									}
								/>
							) : (
								<File
									key={selectedPath}
									options={editableOptions}
									// A deleted file shows its last contents and cannot be edited.
									edit={isEditing && newContents !== undefined}
									file={{
										name: selectedPath,
										contents: newContents ?? oldContents ?? "",
									}}
									onEditChange={(event) =>
										handleEditChange(event.file.name, event.file.contents)
									}
									onEditComplete={(event) =>
										handleEditComplete(event.file.name, event.file.contents)
									}
								/>
							)}
						</EditProvider>
					</div>
				</TabsContent>
				<TabsContent
					forceMount
					data-slot={"terminal"}
					className={
						"h-full min-w-0 bg-terminal data-[state=inactive]:hidden md:border-t md:data-[state=inactive]:block"
					}
					value={"terminal"}
				>
					<Terminal
						className={"h-full"}
						autoResize
						cursorBlink={false}
						onData={handleData}
						onReady={handleReady}
					/>
				</TabsContent>
			</div>
		</Tabs>
	);
}

type FileMenuProps = {
	label: string;
	onClose: () => void;
	children: ReactNode;
};

/**
 * The file tree's action menu. It takes focus when it opens, moves between items with the
 * arrow keys, and closes on Escape, which returns focus to the tree row.
 */
function FileMenu(props: FileMenuProps) {
	const { label, onClose, children } = props;
	const menuRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
	}, []);

	useEffect(() => {
		const menu = menuRef.current;
		const items = () => [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

		// A native listener, because the tree stops keyboard events before React sees them.
		const handleKeyDown = (event: globalThis.KeyboardEvent) => {
			const all = items();
			const index = all.findIndex((item) => item === document.activeElement);
			const targets: Record<string, number> = {
				ArrowDown: index + 1,
				ArrowUp: index - 1,
				Home: 0,
				End: -1,
			};
			const target = targets[event.key];
			if (target !== undefined) {
				all.at(target % all.length)?.focus();
			} else if (event.key === "Escape") {
				onClose();
			} else {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
		};
		menu?.addEventListener("keydown", handleKeyDown);
		return () => menu?.removeEventListener("keydown", handleKeyDown);
	}, [onClose]);

	return (
		<div
			ref={menuRef}
			aria-label={label}
			className={
				"relative top-4 z-20 flex min-w-36 -translate-x-full flex-col rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
			}
			role={"menu"}
		>
			{children}
		</div>
	);
}
