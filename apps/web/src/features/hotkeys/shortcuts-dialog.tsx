import {
	HotkeysProvider,
	useFormatForDisplay,
	useHotkey,
	useHotkeyRegistrations,
} from "@tanstack/react-hotkeys";
import { useStore } from "@tanstack/react-store";

import { useId } from "react";
import { createCallable } from "react-call";
import type { CallContext } from "react-call";

import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/ui/components/dialog";
import { Kbd, KbdGroup } from "@/ui/components/kbd";
import { Switch } from "@/ui/components/switch";
import { hotkeyPreferences } from "./preferences";
import { hotkeyScopes } from "./scopes";
import { shortcutSections } from "./shortcuts";
import type { Shortcut } from "./shortcuts";

/** Matches the dialog's exit animation, so it plays before the dialog unmounts. */
const exitDuration = 200;

/** Lists the hotkeys registered on the current page. Open it with `ShortcutsDialog.upsert()`. */
export const ShortcutsDialog = createCallable(function ShortcutsDialog({ call }) {
	return (
		// The dialog owns the keyboard while it is open.
		<HotkeysProvider exclusive scope={hotkeyScopes.shortcuts}>
			<ShortcutsDialogContent call={call} />
		</HotkeysProvider>
	);
}, exitDuration);

type ShortcutsDialogContentProps = {
	call: CallContext<void, void, {}>;
};

function ShortcutsDialogContent(props: ShortcutsDialogContentProps) {
	const { call } = props;
	const sections = shortcutSections(useHotkeyRegistrations());
	const singleKeyShortcuts = useStore(hotkeyPreferences, (state) => state.singleKeyShortcuts);
	const switchId = useId();

	// The keys that open the dialog also close it.
	useHotkey("?", () => call.end());
	useHotkey("Mod+/", () => call.end());

	return (
		<Dialog
			open={!call.ended}
			onOpenChange={(isOpen) => {
				if (!isOpen) call.end();
			}}
		>
			<DialogContent className={"max-h-dvh overflow-y-auto"}>
				<DialogHeader>
					<DialogTitle>Keyboard shortcuts</DialogTitle>
					<DialogDescription>Shortcuts that work on this page.</DialogDescription>
				</DialogHeader>
				{sections.map((section) => (
					<section key={section.scope} className={"flex flex-col gap-2"}>
						<h3
							className={
								"text-xs font-medium tracking-wider text-muted-foreground uppercase"
							}
						>
							{section.title}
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

type ShortcutRowProps = {
	shortcut: Shortcut;
};

function ShortcutRow(props: ShortcutRowProps) {
	const { shortcut } = props;
	const formatForDisplay = useFormatForDisplay();

	return (
		<li
			data-disabled={shortcut.isDisabled}
			className={
				"flex items-center justify-between gap-4 py-1.5 text-sm data-[disabled=true]:text-muted-foreground"
			}
		>
			<span className={"flex flex-col"}>
				{shortcut.name}
				{shortcut.description === undefined ? null : (
					<span className={"text-xs text-muted-foreground"}>{shortcut.description}</span>
				)}
			</span>
			<span className={"flex shrink-0 items-center gap-2"}>
				{shortcut.hotkeys.map((hotkey, index) => {
					const steps = typeof hotkey === "string" ? [hotkey] : hotkey;
					return (
						<span key={steps.join(" ")} className={"flex items-center gap-2"}>
							{index === 0 ? null : (
								<span className={"text-xs text-muted-foreground"}>or</span>
							)}
							<KbdGroup>
								{steps.flatMap((step) =>
									formatForDisplay(step, { parts: true }).map((part) => (
										<Kbd key={`${step}-${part}`}>{part}</Kbd>
									)),
								)}
							</KbdGroup>
						</span>
					);
				})}
			</span>
		</li>
	);
}
