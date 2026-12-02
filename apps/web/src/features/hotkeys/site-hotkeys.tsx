import { HotkeysProvider, useFormatForDisplay, useHotkey } from "@tanstack/react-hotkeys";
import { useHydrated } from "@tanstack/react-router";
import { useStore } from "@tanstack/react-store";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { useTheme } from "fumadocs-ui/provider/base";

import { useEffect } from "react";
import type { PropsWithChildren } from "react";
import { flushSync } from "react-dom";

import { hotkeyPreferences } from "./preferences";
import { ShortcutsDialog } from "./shortcuts-dialog";

/**
 * Registers the site-wide hotkeys and hosts the shortcuts dialog. Render it inside
 * Fumadocs' `RootProvider`, whose theme and search state the hotkeys drive.
 */
export function SiteHotkeys(props: PropsWithChildren) {
	const { children } = props;
	const singleKeyShortcuts = useStore(hotkeyPreferences, (state) => state.singleKeyShortcuts);

	useEffect(() => hotkeyPreferences.actions.load(), []);

	return (
		<HotkeysProvider suspendCharacterKeys={!singleKeyShortcuts}>
			<GlobalHotkeys />
			{children}
			<ShortcutsDialog />
		</HotkeysProvider>
	);
}

function openShortcuts() {
	void ShortcutsDialog.upsert();
}

function GlobalHotkeys() {
	const { resolvedTheme, setTheme } = useTheme();
	const { open: isSearchOpen, setOpenSearch } = useSearchContext();

	useHotkey("?", openShortcuts, { meta: { name: "Keyboard shortcuts" } });
	// Works while single-key shortcuts are turned off.
	useHotkey("Mod+/", openShortcuts, { meta: { name: "Keyboard shortcuts" } });

	useHotkey("Mod+K", () => setOpenSearch(!isSearchOpen), {
		meta: { name: "Search" },
		requireReset: true,
	});

	useHotkey(
		"D",
		() => {
			const next = resolvedTheme === "dark" ? "light" : "dark";
			if ("startViewTransition" in document) {
				document.startViewTransition(() => flushSync(() => setTheme(next)));
			} else {
				setTheme(next);
			}
		},
		{ meta: { name: "Toggle dark mode" }, requireReset: true },
	);

	return null;
}

/**
 * Labels for the search button, which shows the search hotkey. Platform labels such as ⌘
 * wait for hydration, because prerendered pages cannot know the platform.
 */
export const searchHotkeyLabels = [
	// Fumadocs matches these against key presses too, which the registered hotkey handles.
	{ key: () => false, display: <SearchModifierLabel /> },
	{ key: () => false, display: "K" },
];

function SearchModifierLabel() {
	const formatForDisplay = useFormatForDisplay();
	const isHydrated = useHydrated();
	const [modifier] = formatForDisplay("Mod+K", { parts: true });

	return isHydrated ? modifier : "Ctrl";
}
