import { Terminal as TerminalView } from "@wterm/react";
import type { WTerm } from "@wterm/react";
import { Scope } from "effect";
import type { ManagedRuntime } from "effect";

import { useImperativeHandle, useRef } from "react";
import type { Ref } from "react";

import type { WorkspaceRuntime } from "@/features/workspace";
import { makeTerminalSession } from "./session";
import type { TerminalSession } from "./session";

export type TerminalHandle = {
	focus: () => void;
};

type Props = {
	runtime: ManagedRuntime.ManagedRuntime<WorkspaceRuntime, never>;
	/** Holds the session. Close it before disposing the runtime. */
	scope: Scope.Closeable;
	prompt: string;
	/** Text written before the first prompt, sized to the terminal's columns. */
	greeting: (columns: number) => string;
	/** wterm focuses the terminal on start, and the terminal keeps every key it receives. */
	isAutoFocused?: boolean;
	onExit: () => void;
	ref?: Ref<TerminalHandle>;
};

/** A shell over the workspace, running in the browser. */
export function Terminal(props: Props) {
	const { runtime, scope, prompt, greeting, isAutoFocused = true, onExit, ref } = props;

	const sessionRef = useRef<TerminalSession>(null);
	const wtermRef = useRef<WTerm>(null);

	useImperativeHandle(ref, () => ({ focus: () => wtermRef.current?.focus() }), []);

	function handleReady(wterm: WTerm) {
		wtermRef.current = wterm;
		const focused = document.activeElement;
		if (!isAutoFocused && focused instanceof HTMLElement && wterm.element.contains(focused)) {
			focused.blur();
		}
		// The terminal measures its columns after the next layout, so wait for it before
		// writing the greeting.
		requestAnimationFrame(() => requestAnimationFrame(() => startSession(wterm)));
	}

	function startSession(wterm: WTerm) {
		wterm.write(greeting(wterm.cols));
		sessionRef.current = runtime.runSync(
			makeTerminalSession({
				write: (text) => wterm.write(text),
				prompt,
				onExit,
			}).pipe(Scope.provide(scope)),
		);
	}

	function handleData(data: string) {
		sessionRef.current?.input(data);
	}

	return (
		<TerminalView
			autoResize
			className={"h-full"}
			cursorBlink={false}
			onData={handleData}
			onReady={handleReady}
		/>
	);
}
