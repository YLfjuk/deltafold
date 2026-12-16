import { hotkey } from "@tanstack/react-hotkeys";

export const rootHotkeys = {
	cheatsheet: hotkey({ default: "?", alternates: ["Mod+/"] }),
	search: hotkey("Mod+K"),
	theme: hotkey("D"),
} as const;
