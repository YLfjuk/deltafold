import {
	HotkeysProvider,
	useHotkeys,
	useHotkeyRegistrations,
	useHotkeyScopesState,
} from "@tanstack/react-hotkeys";
import { useStore } from "@tanstack/react-store";

import { useId, useState } from "react";
import { createCallable } from "react-call";
import type { CallContext } from "react-call";

import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/ui/components/dialog";
import { Switch } from "@/ui/components/switch";
import { rootHotkeys } from "../constants";
import { hotkeyPreferences } from "../preferences";
import { hotkeySections } from "./sections";
import { ShortcutRow } from "./shortcut-row";

/** Matches the dialog's exit animation, so it plays before the dialog unmounts. */
const exitDuration = 200;

export const Cheatsheet = createCallable(function Cheatsheet({ call }) {
	return (
		<HotkeysProvider exclusive scope={"cheatsheet"}>
			<CheatsheetContent call={call} />
		</HotkeysProvider>
	);
}, exitDuration);

type CheatsheetContentProps = {
	call: CallContext<void, void, {}>;
};

function CheatsheetContent(props: CheatsheetContentProps) {
	const { call } = props;

	const { active } = useHotkeyScopesState();
	const sections = hotkeySections(useHotkeyRegistrations(), active);
	const singleKeyShortcuts = useStore(hotkeyPreferences, (state) => state.singleKeyShortcuts);
	const switchId = useId();
	const [opener] = useState(() => document.activeElement);

	useHotkeys(
		rootHotkeys.cheatsheet.map((hotkey) => ({
			hotkey,
			callback: (event: KeyboardEvent) => {
				if (!event.repeat) call.end();
			},
		})),
	);

	return (
		<Dialog
			open={!call.ended}
			onOpenChange={(isOpen) => {
				if (!isOpen) call.end();
			}}
		>
			<DialogContent
				className={"max-h-dvh overflow-y-auto"}
				onCloseAutoFocus={(event) => {
					if (!(opener instanceof HTMLElement)) return;

					event.preventDefault();
					opener.focus();
				}}
			>
				<DialogHeader>
					<DialogTitle>Cheatsheet</DialogTitle>
					<DialogDescription>Shortcuts that work on this page.</DialogDescription>
				</DialogHeader>
				{sections.map((section) => (
					<section key={section.scope} className={"flex flex-col gap-2"}>
						<h3
							className={
								"text-xs font-medium tracking-wider text-muted-foreground uppercase"
							}
						>
							{section.scope}
						</h3>
						<ul className={"flex flex-col"}>
							{section.shortcuts.map((shortcut) => (
								<ShortcutRow key={shortcut.name} shortcut={shortcut} />
							))}
						</ul>
					</section>
				))}
				<div className={"flex items-center justify-between gap-4 border-t pt-4"}>
					<label className={"flex flex-col gap-0.5"} htmlFor={switchId}>
						<span className={"text-sm font-medium"}>Single-key shortcuts</span>
						<span className={"text-xs text-muted-foreground"}>
							Shortcuts without a modifier, such as ?.
						</span>
					</label>
					<Switch
						checked={singleKeyShortcuts}
						id={switchId}
						onCheckedChange={hotkeyPreferences.actions.setSingleKeyShortcuts}
					/>
				</div>
			</DialogContent>
		</Dialog>
	);
}
