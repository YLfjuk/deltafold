/** Hotkey scopes, one per part of the site. Hotkeys outside a scoped provider are global. */
export const hotkeyScopes = {
	global: "global",
	docs: "docs",
	playground: "playground",
	shortcuts: "shortcuts",
} as const;

export type HotkeyScope = (typeof hotkeyScopes)[keyof typeof hotkeyScopes];

/** Section titles in the shortcuts dialog, in display order. */
export const scopeTitles: ReadonlyMap<string, string> = new Map([
	[hotkeyScopes.global, "General"],
	[hotkeyScopes.docs, "Docs"],
	[hotkeyScopes.playground, "Playground"],
]);
