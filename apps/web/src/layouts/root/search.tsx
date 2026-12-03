import { useFormatForDisplay } from "@tanstack/react-hotkeys";
import { useHydrated } from "@tanstack/react-router";

/**
 * Labels for the search button. The ⌘ label waits for hydration, because prerendered pages
 * cannot know the platform.
 */
export const searchHotkeyLabels = [
	// `key` never matches, so only the Mod+K hotkey opens search.
	{ key: () => false, display: <SearchModifierLabel /> },
	{ key: () => false, display: "K" },
];

function SearchModifierLabel() {
	const formatForDisplay = useFormatForDisplay();
	const isHydrated = useHydrated();
	const [modifier] = formatForDisplay("Mod+K", { parts: true });

	return isHydrated ? modifier : "Ctrl";
}
