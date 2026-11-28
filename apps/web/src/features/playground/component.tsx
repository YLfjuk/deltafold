import { Editor } from "@pierre/diffs/edit";
import { EditProvider, File, MultiFileDiff } from "@pierre/diffs/react";
import type { EditorFactory } from "@pierre/diffs/react";
import { FileTree, useFileTree } from "@pierre/trees/react";
import { Terminal } from "@wterm/react";
import type { WTerm } from "@wterm/react";
import { Effect, Exit, ManagedRuntime, Scope } from "effect";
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

import { Button } from "@/design/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/design/ui/tabs";
import { workspaceChanges } from "./changes";
import { greeting, prompt } from "./greeting";
import { justBashRuntime } from "./just-bash";
import { PlaygroundRuntime } from "./runtime";
import type { Files } from "./runtime";
import { starterFiles } from "./starter";
import { makeTerminalSession } from "./terminal-session";
import type { TerminalSession } from "./terminal-session";

// Lets edit mode reuse the rendered lines instead of highlighting the file again.
const editableOptions = { useTokenTransformer: true };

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

/** Tree paths include deleted files, so the tree can still mark them. */
function treePaths(files: Files): string[] {
	return [...new Set([...starterFiles.keys(), ...files.keys()])].toSorted();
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

	return (
		<Workspace
			key={session.id}
			runtime={session.runtime}
			scope={session.scope}
			onReset={() => setGeneration(generation + 1)}
		/>
	);
}

type Pane = "files" | "editor" | "terminal";

type WorkspaceProps = Omit<Session, "id"> & {
	onReset: () => void;
};

function Workspace(props: WorkspaceProps) {
	const { runtime, scope, onReset } = props;

	const [files, setFiles] = useState<Files>(starterFiles);
	const [selectedPath, setSelectedPath] = useState("migrate.sh");
	const [isEditing, setIsEditing] = useState(false);
	const [isShowingChanges, setIsShowingChanges] = useState(false);
	const [pane, setPane] = useState<Pane>("terminal");
	const { model } = useFileTree({
		paths: treePaths(starterFiles),
		initialExpansion: "open",
		initialSelectedPaths: ["migrate.sh"],
		onSelectionChange: (paths) => {
			const [path] = paths;
			if (path === undefined) return;
			setSelectedPath(path);
			// On narrow screens, picking a file opens it.
			setPane("editor");
		},
	});
	const sessionRef = useRef<TerminalSession>(null);

	function showFiles(next: Files) {
		setFiles(next);
		model.resetPaths(treePaths(next));
		model.setGitStatus(workspaceChanges(starterFiles, next));
	}

	function refreshFiles() {
		void runtime.runPromise(readFiles).then(showFiles);
	}

	function handleReady(wterm: WTerm) {
		wterm.write(greeting);
		sessionRef.current = runtime.runSync(
			makeTerminalSession({
				write: (text) => wterm.write(text),
				prompt,
				onExit: refreshFiles,
			}).pipe(Scope.provide(scope)),
		);
	}

	function handleData(data: string) {
		sessionRef.current?.input(data);
	}

	function handleEditComplete(contents: string | undefined) {
		if (contents === undefined) return "reject" as const;
		void runtime.runPromise(writeFile(selectedPath, contents)).then(refreshFiles);
		return "accept" as const;
	}

	function handlePaneChange(value: string) {
		if (value === "files" || value === "editor" || value === "terminal") setPane(value);
	}

	const oldContents = starterFiles.get(selectedPath);
	const newContents = files.get(selectedPath);
	const isChanged = oldContents !== newContents;
	// An unchanged file has no diff to show.
	const showsChanges = isShowingChanges && isChanged;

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
						"h-full bg-card data-[state=inactive]:hidden md:row-span-2 md:border-e md:data-[state=inactive]:block"
					}
					value={"files"}
				>
					<FileTree className={"h-full"} model={model} />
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
								aria-label={showsChanges ? "Show file" : "Show changes"}
								aria-pressed={showsChanges}
								disabled={!isChanged}
								size={"icon-sm"}
								title={showsChanges ? "Show file" : "Show changes"}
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
								aria-label={isEditing ? "Stop editing" : "Edit file"}
								aria-pressed={isEditing}
								disabled={newContents === undefined}
								size={"icon-sm"}
								title={isEditing ? "Stop editing" : "Edit file"}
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
								onClick={onReset}
							>
								<RotateCcw aria-hidden className={"size-4"} />
							</Button>
						</div>
					</div>
					<div className={"min-h-0 flex-1 overflow-auto"}>
						<EditProvider createEditor={createEditor}>
							{showsChanges ? (
								<MultiFileDiff
									key={selectedPath}
									options={editableOptions}
									edit={isEditing}
									oldFile={{ name: selectedPath, contents: oldContents ?? "" }}
									newFile={{ name: selectedPath, contents: newContents ?? "" }}
									onEditComplete={(event) =>
										handleEditComplete(event.newFile?.contents)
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
									onEditComplete={(event) =>
										handleEditComplete(event.file.contents)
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
