import { Terminal as TerminalView } from "@wterm/react";
import type { WTerm } from "@wterm/react";
import { Scope } from "effect";
import type { ManagedRuntime } from "effect";

import { useImperativeHandle, useRef } from "react";
import type { FocusEvent, Ref } from "react";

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
	onExit: () => void;
	ref?: Ref<TerminalHandle>;
};

export function Terminal(props: Props) {
	const { runtime, scope, prompt, greeting, onExit, ref } = props;

	const sessionRef = useRef<TerminalSession>(null);
	const wtermRef = useRef<WTerm>(null);
	const focusBeforeReadyRef = useRef<Element>(null);

	useImperativeHandle(ref, () => ({ focus: () => wtermRef.current?.focus() }), []);

	function handleReady(wterm: WTerm) {
		wtermRef.current = wterm;
		// wterm focuses itself on start. Give focus back, so page hotkeys work until the user
		// opens the terminal.
		const focused = document.activeElement;
		const previous = focusBeforeReadyRef.current;

		if (focused instanceof HTMLElement && wterm.element.contains(focused)) {
			if (previous instanceof HTMLElement && previous.isConnected) {
				previous.focus();
			} else {
				focused.blur();
			}
		}

		// The terminal keeps modified keys too, so page hotkeys like Mod+K don't fire from it.
		wterm.element.addEventListener("keydown", (event) => {
			if (event.metaKey || event.ctrlKey) event.stopPropagation();
		});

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

	function handleFocus(event: FocusEvent) {
		if (wtermRef.current === null) focusBeforeReadyRef.current = event.relatedTarget;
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
			onFocus={handleFocus}
			onReady={handleReady}
		/>
	);
}
