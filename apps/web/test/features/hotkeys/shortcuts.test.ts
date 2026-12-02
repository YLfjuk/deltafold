import { describe, expect, it } from "vite-plus/test";

import { hotkeyScopes } from "@/features/hotkeys/scopes";
import { shortcutSections } from "@/features/hotkeys/shortcuts";

describe("shortcutSections", () => {
	it("groups named hotkeys by scope in display order", () => {
		const sections = shortcutSections([
			{
				hotkey: "N",
				status: "active",
				options: { scope: hotkeyScopes.playground, meta: { name: "New file" } },
			},
			{ hotkey: "D", status: "active", options: { meta: { name: "Toggle dark mode" } } },
			{
				hotkey: "Mod+B",
				status: "active",
				options: { scope: hotkeyScopes.docs, meta: { name: "Toggle sidebar" } },
			},
		]);

		expect(
			sections.map((section) => [
				section.title,
				section.shortcuts.map((shortcut) => shortcut.name),
			]),
		).toEqual([
			["General", ["Toggle dark mode"]],
			["Docs", ["Toggle sidebar"]],
			["Playground", ["New file"]],
		]);
	});

	it("merges hotkeys that share a name and keeps a shortcut on while one of them is", () => {
		const [general] = shortcutSections([
			{ hotkey: "?", status: "disabled", options: { meta: { name: "Keyboard shortcuts" } } },
			{
				hotkey: "Mod+/",
				status: "active",
				options: { meta: { name: "Keyboard shortcuts" } },
			},
			{
				hotkey: "C",
				status: "disabled",
				options: { meta: { name: "Show changes", description: "Switches views." } },
			},
		]);

		expect(general?.shortcuts).toEqual([
			{
				name: "Keyboard shortcuts",
				description: undefined,
				hotkeys: ["?", "Mod+/"],
				isDisabled: false,
			},
			{
				name: "Show changes",
				description: "Switches views.",
				hotkeys: ["C"],
				isDisabled: true,
			},
		]);
	});

	it("leaves out unnamed hotkeys and scopes without a section", () => {
		expect(
			shortcutSections([
				{ hotkey: "Escape", status: "active", options: {} },
				{
					hotkey: "?",
					status: "active",
					options: { scope: hotkeyScopes.shortcuts, meta: { name: "Close" } },
				},
			]),
		).toEqual([]);
	});

	it("lists sequences as their steps", () => {
		const [general] = shortcutSections([
			{ hotkey: ["G", "H"], status: "active", options: { meta: { name: "Go home" } } },
		]);

		expect(general?.shortcuts[0]?.hotkeys).toEqual([["G", "H"]]);
	});
});
