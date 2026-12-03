import type { ContextMenuItem, ContextMenuOpenContext } from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import { FilePlus, Pencil, RotateCcw, Trash2 } from "lucide-react";

import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from "react";
import type { Ref } from "react";

import { Button } from "@/design/button";
import { workspaceChanges } from "@/features/workspace";
import type { Files } from "@/features/workspace";
import { FileMenu, FileMenuItem } from "./file-menu";
import { FilterInput } from "./filter-input";
import { NewFileForm } from "./new-file-form";
import type { CreateResult } from "./new-file-form";
import { NoMatches } from "./no-matches";
import { filterPaths, workspaceTreePaths } from "./paths";

/** Resolves to an error message when the workspace rejects the change. */
type Action = Promise<string | undefined>;

export type FileExplorerHandle = {
	focusFilter: () => void;
	openNewFileForm: () => void;
};

type Props = {
	/** The starting files. Deleted ones stay in the tree so they can be restored. */
	baseline: Files;
	files: Files;
	selectedPath: string;
	onSelect: (path: string) => void;
	/** Takes the path as typed. */
	onCreate: (path: string) => Promise<CreateResult>;
	onRename: (sourcePath: string, destinationPath: string, isFolder: boolean) => Action;
	onDelete: (path: string) => Action;
	onRestore: (path: string) => Action;
	/** Shows the page's hotkey on the New file button. */
	newFileHotkey?: { readonly label: string; readonly ariaKeyShortcuts: string | undefined };
	ref?: Ref<FileExplorerHandle>;
};

type NewFileRequest = {
	/** Remounts the form, so reopening it resets its path. */
	readonly id: number;
	readonly prefix: string;
};

/** Lists the workspace files and marks changes. Files can be filtered, created, renamed, deleted, and restored. */
export function FileExplorer(props: Props) {
	const {
		baseline,
		files,
		selectedPath,
		newFileHotkey,
		onSelect,
		onCreate,
		onRename,
		onDelete,
		onRestore,
		ref,
	} = props;

	const [filterQuery, setFilterQuery] = useState("");
	const [newFile, setNewFile] = useState<NewFileRequest>();
	const [error, setError] = useState<string>();

	// The tree's callbacks are set once, so they read the latest props through refs.
	const filesRef = useRef(files);
	// True while code, not the user, updates the tree's paths and selection.
	const isSyncingRef = useRef(false);
	const syncedFilesRef = useRef(files);
	const syncedQueryRef = useRef(filterQuery);
	const filterInputRef = useRef<HTMLInputElement>(null);

	const { model } = useFileTree({
		paths: workspaceTreePaths(baseline, files),
		flattenEmptyDirectories: false,
		initialExpansion: "open",
		initialSelectedPaths: [selectedPath],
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
				run(() => onRename(event.sourcePath, event.destinationPath, event.isFolder));
			},
		},
		onSelectionChange: (paths) => {
			const [path] = paths;
			if (path === undefined || isSyncingRef.current) return;
			// Clicking a folder expands or collapses it without replacing the open file.
			if (!filesRef.current.has(path) && !baseline.has(path)) return;
			onSelect(path);
		},
	});

	/**
	 * Shows the files that match the filter. The selection callback ignores these updates. A
	 * filter change passes `focus: false` to keep focus in its input.
	 */
	const syncTree = useEffectEvent((focus: boolean) => {
		const visible = filterPaths(workspaceTreePaths(baseline, files), filterQuery);
		if (visible.length === 0) return;
		const shown = new Set(visible);
		isSyncingRef.current = true;
		try {
			model.resetPaths(visible);
			model.setGitStatus(
				workspaceChanges(baseline, files).filter((change) => shown.has(change.path)),
			);
			if (!shown.has(selectedPath)) return;
			for (const existing of model.getSelectedPaths()) {
				if (existing !== selectedPath) model.getItem(existing)?.deselect();
			}
			model.getItem(selectedPath)?.select();
			if (focus) model.focusPath(selectedPath);
		} finally {
			isSyncingRef.current = false;
		}
	});

	useEffect(() => {
		filesRef.current = files;
	}, [files]);

	// Skip the first render, where the tree already shows these files.
	useEffect(() => {
		if (syncedQueryRef.current === filterQuery) return;
		syncedQueryRef.current = filterQuery;
		syncTree(false);
	}, [filterQuery]);

	useEffect(() => {
		if (syncedFilesRef.current === files) return;
		syncedFilesRef.current = files;
		syncTree(true);
	}, [files]);

	function run(action: () => Action) {
		setError(undefined);
		void action().then(setError);
	}

	function openNewFileForm(prefix = "") {
		setNewFile((current) => ({ id: (current?.id ?? 0) + 1, prefix }));
	}

	useImperativeHandle(ref, () => ({
		focusFilter: () => filterInputRef.current?.focus(),
		openNewFileForm: () => openNewFileForm(),
	}));

	function handleCreated(path: string) {
		setNewFile(undefined);
		// Clear an active filter if it would hide the new file.
		const query = filterQuery.trim().toLowerCase();
		if (query !== "" && !path.toLowerCase().includes(query)) setFilterQuery("");
	}

	function handleClearFilter() {
		setFilterQuery("");
		filterInputRef.current?.focus();
	}

	function renderContextMenu(item: ContextMenuItem, context: ContextMenuOpenContext) {
		const isFolder = item.kind === "directory";
		const existsInWorkspace = isFolder || files.has(item.path);
		const canRestore = !isFolder && !existsInWorkspace && baseline.has(item.path);

		return (
			<FileMenu label={`Actions for ${item.path}`} onClose={() => context.close()}>
				{isFolder ? (
					<FileMenuItem
						onSelect={() => {
							context.close();
							// Folder paths already end with a slash.
							openNewFileForm(item.path);
						}}
					>
						<FilePlus aria-hidden className={"size-3.5"} />
						New file
					</FileMenuItem>
				) : null}
				{existsInWorkspace ? (
					<>
						<FileMenuItem
							onSelect={() => {
								context.close({ restoreFocus: false });
								model.startRenaming(item.path);
							}}
						>
							<Pencil aria-hidden className={"size-3.5"} />
							Rename
						</FileMenuItem>
						<FileMenuItem
							isDestructive
							onSelect={() => {
								context.close();
								run(() => onDelete(item.path));
							}}
						>
							<Trash2 aria-hidden className={"size-3.5"} />
							Delete
						</FileMenuItem>
					</>
				) : null}
				{canRestore ? (
					<FileMenuItem
						onSelect={() => {
							context.close();
							run(() => onRestore(item.path));
						}}
					>
						<RotateCcw aria-hidden className={"size-3.5"} />
						Restore starter file
					</FileMenuItem>
				) : null}
			</FileMenu>
		);
	}

	const trimmedFilter = filterQuery.trim();
	const hasNoFilterMatches =
		trimmedFilter !== "" &&
		filterPaths(workspaceTreePaths(baseline, files), filterQuery).length === 0;
	const changes = workspaceChanges(baseline, files);

	return (
		<>
			<div
				className={
					"flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-card px-3"
				}
			>
				<span
					className={"text-xs font-medium tracking-wider text-muted-foreground uppercase"}
				>
					Files
				</span>
				<Button
					aria-keyshortcuts={newFileHotkey?.ariaKeyShortcuts}
					aria-label={"New file"}
					size={"icon-sm"}
					title={newFileHotkey?.label ?? "New file"}
					type={"button"}
					variant={"ghost"}
					onClick={() => openNewFileForm()}
				>
					<FilePlus aria-hidden className={"size-4"} />
				</Button>
			</div>
			<div className={"shrink-0 px-3 pt-2.5 pb-1.5"}>
				<FilterInput
					ref={filterInputRef}
					value={filterQuery}
					onChange={setFilterQuery}
					onClear={handleClearFilter}
				/>
			</div>
			{error !== undefined ? (
				<p className={"shrink-0 px-3 pb-1.5 text-xs text-destructive"} role={"alert"}>
					{error}
				</p>
			) : null}
			{newFile !== undefined ? (
				<NewFileForm
					key={newFile.id}
					initialPath={newFile.prefix}
					onClose={() => setNewFile(undefined)}
					onCreate={onCreate}
					onCreated={handleCreated}
				/>
			) : null}
			{hasNoFilterMatches ? (
				<NoMatches query={trimmedFilter} onClear={handleClearFilter} />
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
		</>
	);
}
