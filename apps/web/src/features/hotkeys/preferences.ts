import { createStore } from "@tanstack/react-store";

const storageKey = "deltafold:single-key-shortcuts";

/**
 * Keyboard preferences. Single-key shortcuts such as `?` can be turned off, as WCAG 2.1.4
 * asks, and the choice is kept in this browser.
 */
export const hotkeyPreferences = createStore({ singleKeyShortcuts: true }, ({ setState }) => ({
	/** Reads the saved choice. Storage can be unavailable, such as in a private window. */
	load: () => {
		try {
			const saved = localStorage.getItem(storageKey);
			if (saved !== null) setState(() => ({ singleKeyShortcuts: saved === "on" }));
		} catch {
			// Keep the default.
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
