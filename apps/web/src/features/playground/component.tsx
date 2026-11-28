import { Editor } from "@pierre/diffs/edit";
import { EditProvider, File, MultiFileDiff } from "@pierre/diffs/react";
import type { EditorFactory } from "@pierre/diffs/react";
import { FileTree, useFileTree } from "@pierre/trees/react";
import { Terminal } from "@wterm/react";
import type { WTerm } from "@wterm/react";
import { Effect, Exit, ManagedRuntime, Scope } from "effect";
import { FileText, GitCompare, Pencil, PencilOff } from "lucide-react";

import { useEffect, useRef, useState } from "react";

import { workspaceChanges } from "./changes";
import { justBashRuntime } from "./just-bash";
import { PlaygroundRuntime } from "./runtime";
import type { Files } from "./runtime";
import { starterFiles } from "./starter";
import { makeTerminalSession } from "./terminal-session";
import type { TerminalSession } from "./terminal-session";

// Lets edit mode reuse the rendered lines instead of highlighting the file again.
const editableOptions = { useTokenTransformer: true };

const greeting = "Run sh migrate.sh to upgrade this project.\r\n";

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
	readonly runtime: PlaygroundManagedRuntime;
	/** Holds the terminal session. Close it before disposing the runtime. */
	readonly scope: Scope.Closeable;
};

export function Playground() {
	const [session, setSession] = useState<Session>();

	// Each mount gets a fresh workspace.
	useEffect(() => {
		const next = {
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
	}, []);

	if (session === undefined) return null;

	return <Workspace runtime={session.runtime} scope={session.scope} />;
}

type WorkspaceProps = Session;

function Workspace(props: WorkspaceProps) {
	const { runtime, scope } = props;

	const [files, setFiles] = useState<Files>(starterFiles);
	const [selectedPath, setSelectedPath] = useState("migrate.sh");
	const [isEditing, setIsEditing] = useState(false);
	const [isShowingChanges, setIsShowingChanges] = useState(false);
	const { model } = useFileTree({
		paths: treePaths(starterFiles),
		initialExpansion: "open",
		onSelectionChange: (paths) => {
			const [path] = paths;
			if (path !== undefined) setSelectedPath(path);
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

	const oldContents = starterFiles.get(selectedPath);
	const newContents = files.get(selectedPath);
	const isChanged = oldContents !== newContents;
	// An unchanged file has no diff to show.
	const showsChanges = isShowingChanges && isChanged;

	return (
		<div className={"flex min-h-0 flex-1 flex-col gap-3 p-3 md:flex-row"}>
			<FileTree className={"min-h-64 rounded-md border md:w-64 md:shrink-0"} model={model} />
			<div className={"flex min-w-0 flex-1 flex-col gap-3"}>
				<div className={"flex items-center justify-between gap-2"}>
					<span className={"truncate font-mono text-sm"}>{selectedPath}</span>
					<div className={"flex gap-2"}>
						<button
							aria-label={showsChanges ? "Show file" : "Show changes"}
							aria-pressed={showsChanges}
							className={"rounded-md border p-2"}
							disabled={!isChanged}
							type={"button"}
							onClick={() => setIsShowingChanges(!showsChanges)}
						>
							{showsChanges ? (
								<FileText className={"size-4"} />
							) : (
								<GitCompare className={"size-4"} />
							)}
						</button>
						<button
							aria-label={isEditing ? "Stop editing" : "Edit file"}
							aria-pressed={isEditing}
							className={"rounded-md border p-2"}
							disabled={newContents === undefined}
							type={"button"}
							onClick={() => setIsEditing(!isEditing)}
						>
							{isEditing ? (
								<PencilOff className={"size-4"} />
							) : (
								<Pencil className={"size-4"} />
							)}
						</button>
					</div>
				</div>
				<EditProvider createEditor={createEditor}>
					{showsChanges ? (
						<MultiFileDiff
							key={selectedPath}
							className={"min-h-48 overflow-auto rounded-md border"}
							options={editableOptions}
							edit={isEditing}
							oldFile={{ name: selectedPath, contents: oldContents ?? "" }}
							newFile={{ name: selectedPath, contents: newContents ?? "" }}
							onEditComplete={(event) => handleEditComplete(event.newFile?.contents)}
						/>
					) : (
						<File
							key={selectedPath}
							className={"min-h-48 overflow-auto rounded-md border"}
							options={editableOptions}
							// A deleted file shows its last contents and cannot be edited.
							edit={isEditing && newContents !== undefined}
							file={{
								name: selectedPath,
								contents: newContents ?? oldContents ?? "",
							}}
							onEditComplete={(event) => handleEditComplete(event.file.contents)}
						/>
					)}
				</EditProvider>
				<Terminal
					className={"h-72 rounded-md border"}
					autoResize
					cursorBlink
					onData={handleData}
					onReady={handleReady}
				/>
			</div>
		</div>
	);
}
