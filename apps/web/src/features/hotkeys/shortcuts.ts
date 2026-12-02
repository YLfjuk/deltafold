import type { HotkeyRegistrationView } from "@tanstack/react-hotkeys";

import { hotkeyScopes, scopeTitles } from "./scopes";

type Registration = Pick<HotkeyRegistrationView, "hotkey" | "options" | "status">;

export type Shortcut = {
	readonly name: string;
	readonly description: string | undefined;
	/** Every hotkey registered under this name, such as `?` and `Mod+/`. */
	readonly hotkeys: ReadonlyArray<Registration["hotkey"]>;
	/** Whether every hotkey for it is turned off right now. */
	readonly isDisabled: boolean;
};

export type ShortcutSection = {
	readonly scope: string;
	readonly title: string;
	readonly shortcuts: ReadonlyArray<Shortcut>;
};

/**
 * Groups registered hotkeys by scope for the shortcuts dialog. Hotkeys without a name and
 * scopes without a title, such as the dialog's own, are left out. Hotkeys that share a name
 * in a scope become one shortcut.
 */
export function shortcutSections(registrations: Iterable<Registration>): ShortcutSection[] {
	const byScope = new Map<string, Map<string, Shortcut>>();

	for (const registration of registrations) {
		const { meta, scope = hotkeyScopes.global } = registration.options;
		if (meta?.name === undefined || !scopeTitles.has(scope)) continue;

		const shortcuts = byScope.get(scope) ?? new Map<string, Shortcut>();
		byScope.set(scope, shortcuts);
		const existing = shortcuts.get(meta.name);
		const isDisabled = registration.status === "disabled";
		shortcuts.set(meta.name, {
			name: meta.name,
			description: existing?.description ?? meta.description,
			hotkeys: [...(existing?.hotkeys ?? []), registration.hotkey],
			isDisabled: (existing?.isDisabled ?? true) && isDisabled,
		});
	}

	return [...scopeTitles].flatMap(([scope, title]) => {
		const shortcuts = byScope.get(scope);
		return shortcuts === undefined
			? []
			: [{ scope, title, shortcuts: [...shortcuts.values()] }];
	});
}
