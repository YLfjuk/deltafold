import { useHotkey, useHotkeys } from "@tanstack/react-hotkeys";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { useTheme } from "fumadocs-ui/provider/base";

import { flushSync } from "react-dom";

import { Cheatsheet } from "./cheatsheet";
import { rootHotkeys } from "./constants";

const openCheatsheet = rootHotkeys.cheatsheet.map((hotkey) => ({
	hotkey,
	callback: (event: KeyboardEvent) => {
		if (!event.repeat) void Cheatsheet.upsert();
	},
}));

export function RootHotkeys() {
	const { resolvedTheme, setTheme } = useTheme();
	const { open: isSearchOpen, setOpenSearch } = useSearchContext();

	// The playground editor handles Mod+/ itself and prevents its default.
	useHotkeys(openCheatsheet, { ignoreDefaultPrevented: true, meta: { name: "Cheatsheet" } });
	useHotkey(rootHotkeys.search, () => setOpenSearch(!isSearchOpen), { meta: { name: "Search" } });
	useHotkey(
		rootHotkeys.theme,
		() => {
			const next = resolvedTheme === "dark" ? "light" : "dark";

			if ("startViewTransition" in document) {
				document.startViewTransition(() => flushSync(() => setTheme(next)));
			} else {
				setTheme(next);
			}
		},
		{ meta: { name: "Toggle dark mode" } },
	);

	return null;
}
