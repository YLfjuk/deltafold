import { useHotkey } from "@tanstack/react-hotkeys";
import { Effect } from "effect";
import type { ManagedRuntime, Scope } from "effect";
import {
	FileCode,
	FileText,
	FolderTree,
	GitCompare,
	Pencil,
	PencilOff,
	RotateCcw,
	SquareTerminal,
} from "lucide-react";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/design/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/design/tabs";
import { FileExplorer, workspaceTreePaths } from "@/features/file-explorer";
import type { CreateResult, FileExplorerHandle } from "@/features/file-explorer";
import { FileView } from "@/features/file-view";
import { Terminal } from "@/features/terminal";
import type { TerminalHandle } from "@/features/terminal";
import {
	errorMessage,
	normalizeWorkspacePath,
	readFiles,
	removePath,
	renamePath,
	workspaceChanges,
	writeFile,
} from "@/features/workspace";
import type { Files, WorkspaceError, WorkspaceRuntime } from "@/features/workspace";
import { useDisplayedHotkey } from "@/lib/hotkeys";
import { greeting, prompt } from "./greeting";
import { defaultPath, starterFiles } from "./starter";

type Pane = "files" | "editor" | "terminal";

type Props = {
	initialPath: string;
	runtime: ManagedRuntime.ManagedRuntime<WorkspaceRuntime, never>;
	/** Holds the terminal session. Close it before disposing the runtime. */
	scope: Scope.Closeable;
	onReset: (currentPath: string) => void;
};

export function Workspace(props: Props) {
	const { initialPath, runtime, scope, onReset } = props;

	const [files, setFiles] = useState<Files>(starterFiles);
	const [selectedPath, setSelectedPath] = useState(initialPath);
	const [isEditing, setIsEditing] = useState(false);
	const [isShowingChanges, setIsShowingChanges] = useState(false);
	const [pane, setPane] = useState<Pane>("terminal");

	const filesRef = useRef(files);
	const selectedPathRef = useRef(selectedPath);
	const deletingPathsRef = useRef(new Set<string>());
	// The open editor's unsaved contents, so a rename can save them first.
	const draftRef = useRef<{ readonly path: string; readonly contents: string }>(undefined);
	const explorerRef = useRef<FileExplorerHandle>(null);
	const terminalRef = useRef<TerminalHandle>(null);

	const oldContents = starterFiles.get(selectedPath);
	const newContents = files.get(selectedPath);
	const isChanged = oldContents !== newContents;
	const canEdit = newContents !== undefined;
	// An unchanged file has no diff to show.
	const showsChanges = isShowingChanges && isChanged;

	useHotkey(
		"/",
		() => {
			// A hidden pane can't take focus, so show it first.
			flushSync(() => setPane("files"));
			explorerRef.current?.focusFilter();
		},
		{ meta: { name: "Filter files" } },
	);
	const newFileHotkey = useDisplayedHotkey(
		"N",
		() => {
			setPane("files");
			explorerRef.current?.openNewFileForm();
		},
		{ meta: { name: "New file" } },
	);
	const editHotkey = useDisplayedHotkey(
		"E",
		() => {
			setPane("editor");
			setIsEditing(true);
		},
		{ enabled: canEdit && !isEditing, meta: { name: "Edit file" } },
	);
	// Leaving edit mode saves the file. "always" blocks the browser's save dialog on this
	// page even when the hotkey is disabled.
	const stopEditingHotkey = useDisplayedHotkey("Mod+S", () => setIsEditing(false), {
		enabled: isEditing,
		meta: { name: "Stop editing", description: "Saves the file." },
		preventDefault: "always",
	});
	const changesHotkey = useDisplayedHotkey("C", () => setIsShowingChanges(!showsChanges), {
		enabled: isChanged,
		meta: { name: "Show changes", description: "Switches between the file and its diff." },
	});
	useHotkey(
		"T",
		() => {
			flushSync(() => setPane("terminal"));
			terminalRef.current?.focus();
		},
		{ meta: { name: "Focus terminal", description: "Press Escape, then Tab to leave it." } },
	);

	useEffect(() => {
		filesRef.current = files;
	}, [files]);

	useEffect(() => {
		selectedPathRef.current = selectedPath;
	}, [selectedPath]);

	function showFiles(next: Files, nextSelectedPath?: string) {
		filesRef.current = next;
		setFiles(next);
		const active = nextSelectedPath ?? selectedPathRef.current;
		const resolved =
			next.has(active) || starterFiles.has(active)
				? active
				: (workspaceTreePaths(starterFiles, next)[0] ?? defaultPath);

		if (resolved !== selectedPathRef.current) {
			selectedPathRef.current = resolved;
			setSelectedPath(resolved);
		}

		if (!next.has(resolved)) setIsEditing(false);
	}

	function refreshFiles(nextSelectedPath?: string) {
		return runtime.runPromise(readFiles).then((next) => showFiles(next, nextSelectedPath));
	}

	/** Runs a workspace change and resolves to its error message, if it failed. */
	function attempt(
		change: Effect.Effect<void, WorkspaceError, WorkspaceRuntime>,
		failure: string,
	) {
		return runtime.runPromise(change).then(
			() => undefined,
			(error: unknown) => errorMessage(error, failure),
		);
	}

	function handleSelect(path: string) {
		if (path !== selectedPathRef.current) setIsEditing(false);

		selectedPathRef.current = path;
		setSelectedPath(path);
		// On narrow screens, picking a file opens it.
		setPane("editor");
	}

	async function handleCreate(rawPath: string): Promise<CreateResult> {
		const path = normalizeWorkspacePath(rawPath);

		if (path === undefined) {
			return { isCreated: false, error: "Enter a relative path like src/app.ts." };
		}

		if (files.has(path)) {
			return { isCreated: false, error: "A file with that path already exists." };
		}

		if ([...files.keys()].some((existing) => existing.startsWith(`${path}/`))) {
			return { isCreated: false, error: "A folder with that path already exists." };
		}

		const error = await attempt(writeFile(path, ""), `Could not create ${path}.`);

		if (error !== undefined) return { isCreated: false, error };

		await refreshFiles(path);
		setIsShowingChanges(false);
		setIsEditing(true);
		setPane("editor");
		return { isCreated: true, path };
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
		const error = await attempt(
			Effect.gen(function* () {
				if (renamesDraft) yield* writeFile(draft.path, draft.contents);

				yield* renamePath(sourcePath, destinationPath);
			}),
			`Could not rename ${sourcePath}.`,
		);

		if (error === undefined && renamesDraft) draftRef.current = undefined;

		await refreshFiles(error === undefined ? nextSelected : current);
		return error;
	}

	function isBeingDeleted(path: string) {
		for (const deleting of deletingPathsRef.current) {
			if (path === deleting || path.startsWith(`${deleting}/`)) return true;
		}

		return false;
	}

	async function handleDelete(path: string) {
		deletingPathsRef.current.add(path);
		const active = selectedPathRef.current;

		if (active === path || active.startsWith(`${path}/`)) setIsEditing(false);

		try {
			const error = await attempt(removePath(path), `Could not delete ${path}.`);
			await refreshFiles();
			return error;
		} finally {
			deletingPathsRef.current.delete(path);
		}
	}

	async function handleRestore(path: string) {
		const original = starterFiles.get(path);

		if (original === undefined) return undefined;

		const error = await attempt(writeFile(path, original), `Could not restore ${path}.`);
		await refreshFiles(path);
		return error;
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

	const changesLabel = showsChanges ? "Show file" : "Show changes";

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
					<FileExplorer
						ref={explorerRef}
						baseline={starterFiles}
						files={files}
						newFileHotkey={newFileHotkey}
						selectedPath={selectedPath}
						onCreate={handleCreate}
						onDelete={handleDelete}
						onRename={handleRename}
						onRestore={handleRestore}
						onSelect={handleSelect}
					/>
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
								aria-keyshortcuts={changesHotkey.ariaKeyShortcuts}
								aria-label={changesLabel}
								aria-pressed={showsChanges}
								disabled={!isChanged}
								size={"icon-sm"}
								title={`${changesLabel} (${changesHotkey.keys})`}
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
								aria-keyshortcuts={
									isEditing
										? stopEditingHotkey.ariaKeyShortcuts
										: editHotkey.ariaKeyShortcuts
								}
								aria-label={isEditing ? "Stop editing" : "Edit file"}
								aria-pressed={isEditing}
								disabled={!canEdit}
								size={"icon-sm"}
								title={isEditing ? stopEditingHotkey.label : editHotkey.label}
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
						<FileView
							isEditing={isEditing}
							newContents={newContents}
							oldContents={oldContents}
							path={selectedPath}
							showsChanges={showsChanges}
							onEditChange={handleEditChange}
							onEditComplete={handleEditComplete}
						/>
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
						ref={terminalRef}
						greeting={greeting}
						prompt={prompt}
						runtime={runtime}
						scope={scope}
						onExit={() => void refreshFiles()}
					/>
				</TabsContent>
			</div>
		</Tabs>
	);
}
