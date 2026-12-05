import { describe, expect, it } from "vite-plus/test";

import { hotkeySections } from "@/layouts/root/cheatsheet/sections";

describe("hotkeySections", () => {
	it("lists global hotkeys first, then scopes in the given order", () => {
		const sections = hotkeySections(
			[
				{
					hotkey: "N",
					status: "active",
					options: { scope: "playground", meta: { name: "New file" } },
				},
				{ hotkey: "D", status: "active", options: { meta: { name: "Toggle dark mode" } } },
				{
					hotkey: "Mod+B",
					status: "active",
					options: { scope: "docs", meta: { name: "Toggle sidebar" } },
				},
			],
			["playground", "docs"],
		);

		expect(
			sections.map((section) => [
				section.scope,
				section.shortcuts.map((shortcut) => shortcut.name),
			]),
		).toEqual([
			["global", ["Toggle dark mode"]],
			["playground", ["New file"]],
			["docs", ["Toggle sidebar"]],
		]);
	});

	it("merges hotkeys that share a name and keeps a shortcut on while one of them is", () => {
		const [global] = hotkeySections(
			[
				{ hotkey: "?", status: "disabled", options: { meta: { name: "Cheatsheet" } } },
				{ hotkey: "Mod+/", status: "active", options: { meta: { name: "Cheatsheet" } } },
				{
					hotkey: "C",
					status: "disabled",
					options: { meta: { name: "Show changes", description: "Switches views." } },
				},
			],
			[],
		);

		expect(global?.shortcuts).toEqual([
			{
				name: "Cheatsheet",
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

	it("leaves out unnamed hotkeys and inactive scopes", () => {
		expect(
			hotkeySections(
				[
					{ hotkey: "Escape", status: "active", options: { scope: "cheatsheet" } },
					{
						hotkey: "N",
						status: "active",
						options: { scope: "playground", meta: { name: "New file" } },
					},
				],
				["cheatsheet"],
			),
		).toEqual([]);
	});

	it("lists sequences as their steps", () => {
		const [global] = hotkeySections(
			[{ hotkey: ["G", "H"], status: "active", options: { meta: { name: "Go home" } } }],
			[],
		);

		expect(global?.shortcuts[0]?.hotkeys).toEqual([["G", "H"]]);
	});
});
