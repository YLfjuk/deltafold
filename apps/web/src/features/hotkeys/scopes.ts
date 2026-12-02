import type { ValueOf } from "@/types/value-of";

export const HotkeyScope = {
	Global: "global",
	Docs: "docs",
	Playground: "playground",
	Shortcuts: "shortcuts",
} as const;

export type HotkeyScope = ValueOf<typeof HotkeyScope>;

/** Sections of the shortcuts dialog, in order. Scopes left out get no section. */
export const titleByScope = {
	[HotkeyScope.Global]: "General",
	[HotkeyScope.Docs]: "Docs",
	[HotkeyScope.Playground]: "Playground",
} as const satisfies Partial<Record<HotkeyScope, string>>;
