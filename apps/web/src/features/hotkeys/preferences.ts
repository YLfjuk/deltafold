import { createStore } from "@tanstack/react-store";

const storageKey = "deltafold:single-key-shortcuts";

/** WCAG 2.1.4 asks that single-key shortcuts such as `?` can be turned off. */
export const hotkeyPreferences = createStore({ singleKeyShortcuts: true }, ({ setState }) => ({
	load: () => {
		try {
			const saved = localStorage.getItem(storageKey);
			if (saved !== null) setState(() => ({ singleKeyShortcuts: saved === "on" }));
		} catch {
			// Storage can be unavailable, such as in a private window. Keep the default.
		}
	},
	setSingleKeyShortcuts: (enabled: boolean) => {
		setState(() => ({ singleKeyShortcuts: enabled }));
		try {
			localStorage.setItem(storageKey, enabled ? "on" : "off");
		} catch {
			// The choice lasts until the page reloads.
		}
	},
}));
