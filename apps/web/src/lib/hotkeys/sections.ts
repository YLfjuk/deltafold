import type { HotkeyRegistrationView } from "@tanstack/react-hotkeys";

type Registration = Pick<HotkeyRegistrationView, "hotkey" | "options" | "status">;

export type Shortcut = {
	readonly name: string;
	readonly description: string | undefined;
	/** Every hotkey registered under this name, such as `?` and `Mod+/`. */
	readonly hotkeys: ReadonlyArray<Registration["hotkey"]>;
	/** True when all of its hotkeys are disabled. */
	readonly isDisabled: boolean;
};

export type HotkeySection = {
	readonly scope: string;
	readonly shortcuts: ReadonlyArray<Shortcut>;
};

/** The scope of hotkeys registered outside a scoped provider. */
const globalScope = "global";

/**
 * Groups named hotkeys by scope: global first, then `scopes` in order. Unnamed hotkeys and
 * other scopes are left out, and hotkeys that share a name in a scope become one shortcut.
 */
export function hotkeySections(
	registrations: Iterable<Registration>,
	scopes: ReadonlyArray<string>,
): HotkeySection[] {
	const byScope = new Map<string, Map<string, Shortcut>>();

	for (const registration of registrations) {
		const { meta, scope = globalScope } = registration.options;
		if (meta?.name === undefined) continue;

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

	return [...new Set([globalScope, ...scopes])].flatMap((scope) => {
		const shortcuts = byScope.get(scope);
		return shortcuts === undefined ? [] : { scope, shortcuts: [...shortcuts.values()] };
	});
}
