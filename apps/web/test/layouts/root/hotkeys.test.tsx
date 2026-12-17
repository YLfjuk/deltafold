// @vitest-environment happy-dom
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { createRoot } from "react-dom/client";
import { assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { act } from "react";
import type { PropsWithChildren } from "react";

import { RootLayout } from "@/layouts/root/layout";
import { hotkeyPreferences } from "@/layouts/root/preferences";
import { useDisplayedHotkey } from "@/lib/hotkeys";

vi.mock("fumadocs-ui/provider/tanstack", () => ({
	RootProvider: (props: PropsWithChildren) => props.children,
}));

const edit = vi.fn<() => void>();
const stopEditing = vi.fn<() => void>();

function Editor() {
	const shortcut = useDisplayedHotkey("E", edit, { meta: { name: "Edit file" } });
	useDisplayedHotkey("Mod+S", stopEditing, {
		enabled: false,
		meta: { name: "Stop editing" },
		preventDefault: "always",
	});
	return <textarea aria-keyshortcuts={shortcut.ariaKeyShortcuts} />;
}

function press(key: string, code: string, options: KeyboardEventInit = {}) {
	const target = document.activeElement ?? document.body;
	const init = { bubbles: true, cancelable: true, key, code, ...options };
	const event = new KeyboardEvent("keydown", init);
	act(() => {
		target.dispatchEvent(event);
		target.dispatchEvent(new KeyboardEvent("keyup", init));
	});
	return event.defaultPrevented;
}

const dialog = () => document.querySelector('[role="dialog"]');

describe("website shortcuts", () => {
	beforeEach(() => {
		vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
		const container = document.body.appendChild(document.createElement("div"));
		const root = createRoot(container);
		act(() => {
			root.render(
				<RootLayout>
					<HotkeysProvider scope={"playground"}>
						<Editor />
					</HotkeysProvider>
				</RootLayout>,
			);
		});
		return () => {
			act(() => root.unmount());
			container.remove();
			hotkeyPreferences.actions.setSingleKeyShortcuts(true);
			localStorage.clear();
			edit.mockClear();
			stopEditing.mockClear();
			vi.unstubAllGlobals();
		};
	});

	it("leaves typing and handled Ctrl+/ to the editor", () => {
		const editor = document.querySelector("textarea");
		assert.isNotNull(editor);
		expect(editor.getAttribute("aria-keyshortcuts")).toBe("E");
		editor.focus();
		expect(press("e", "KeyE")).toBe(false);
		expect(edit).not.toHaveBeenCalled();
		editor.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
		press("/", "Slash", { ctrlKey: true });
		expect(dialog()).toBeNull();
		editor.blur();
		press("e", "KeyE");
		expect(edit).toHaveBeenCalledOnce();
	});

	it("blocks browser save while the stop editing shortcut is disabled", () => {
		expect(press("s", "KeyS", { ctrlKey: true })).toBe(true);
		expect(stopEditing).not.toHaveBeenCalled();
		press("/", "Slash", { ctrlKey: true });
		expect(dialog()?.querySelector('li[data-disabled="true"]')?.textContent).toContain(
			"Stop editing",
		);
		press("?", "Slash", { shiftKey: true });
		expect(dialog()).toBeNull();
	});

	it("lists both shortcuts and suspends the playground while the cheatsheet is open", () => {
		press("?", "Slash", { shiftKey: true, repeat: true });
		expect(dialog()).toBeNull();
		press("?", "Slash", { shiftKey: true });
		const groups = document.querySelectorAll('[data-slot="kbd-group"]');
		expect(Array.from(groups, (group) => group.textContent)).toEqual(
			expect.arrayContaining(["?", "Ctrl/"]),
		);
		expect(dialog()?.textContent).toContain("Edit file");
		press("e", "KeyE");
		expect(edit).not.toHaveBeenCalled();
		press("?", "Slash", { shiftKey: true, repeat: true });
		expect(dialog()).not.toBeNull();
		press("/", "Slash", { ctrlKey: true });
		expect(dialog()).toBeNull();
	});

	it("keeps Ctrl+/ available with single-key shortcuts turned off", () => {
		act(() => hotkeyPreferences.actions.setSingleKeyShortcuts(false));
		press("?", "Slash", { shiftKey: true });
		press("e", "KeyE");
		expect(dialog()).toBeNull();
		expect(edit).not.toHaveBeenCalled();
		press("/", "Slash", { ctrlKey: true });
		expect(dialog()).not.toBeNull();
		press("?", "Slash", { shiftKey: true });
		expect(dialog()).not.toBeNull();
		press("/", "Slash", { ctrlKey: true });
		expect(dialog()).toBeNull();
	});
});
