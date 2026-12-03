import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { Exit, ManagedRuntime, Scope } from "effect";
import { HomeLayout } from "fumadocs-ui/layouts/home";

import { useEffect, useState } from "react";

import { justBashRuntime } from "@/features/workspace";
import type { WorkspaceRuntime } from "@/features/workspace";
import { baseOptions } from "@/layouts/base";
import { defaultPath, starterFiles } from "./starter";
import { Workspace } from "./workspace";

/** The scope of the playground hotkeys. */
export const playgroundHotkeyScope = "playground";

type Session = {
	/** Changes on every reset, so the workspace remounts with the new runtime. */
	readonly id: number;
	readonly runtime: ManagedRuntime.ManagedRuntime<WorkspaceRuntime, never>;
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

	function handleReset(currentPath: string) {
		// Stay on the active file across reset unless reset deletes it.
		setInitialPath(starterFiles.has(currentPath) ? currentPath : defaultPath);
		setGeneration((count) => count + 1);
	}

	return (
		<HomeLayout {...baseOptions()}>
			<HotkeysProvider scope={playgroundHotkeyScope}>
				{session === undefined ? null : (
					<Workspace
						key={session.id}
						initialPath={initialPath}
						runtime={session.runtime}
						scope={session.scope}
						onReset={handleReset}
					/>
				)}
			</HotkeysProvider>
		</HomeLayout>
	);
}
