import type { Hotkey } from "@tanstack/react-hotkeys";

export const rootHotkeys = {
	cheatsheet: ["?", "Mod+/"],
	search: "Mod+K",
	theme: "D",
} as const satisfies Record<string, Hotkey | ReadonlyArray<Hotkey>>;
