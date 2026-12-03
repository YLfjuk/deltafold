import { useHotkey } from "@tanstack/react-hotkeys";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import { useTheme } from "fumadocs-ui/provider/base";

import { flushSync } from "react-dom";

import { Cheatsheet } from "./cheatsheet";

function openCheatsheet() {
	void Cheatsheet.upsert();
}

/** Hotkeys for every page. Render inside Fumadocs' `RootProvider`, whose theme and search they change. */
export function RootHotkeys() {
	const { resolvedTheme, setTheme } = useTheme();
	const { open: isSearchOpen, setOpenSearch } = useSearchContext();

	useHotkey("?", openCheatsheet, { meta: { name: "Cheatsheet" } });
	// Works while single-key shortcuts are turned off.
	useHotkey("Mod+/", openCheatsheet, { meta: { name: "Cheatsheet" } });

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
