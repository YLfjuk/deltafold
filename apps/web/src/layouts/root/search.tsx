import { useFormatForDisplay } from "@tanstack/react-hotkeys";
import { useHydrated } from "@tanstack/react-router";

import { rootHotkeys } from "./constants";

// `key` never matches, so only the search hotkey opens it.
export const searchHotkeyLabels = [{ key: () => false, display: <SearchHotkeyLabel /> }];

function SearchHotkeyLabel() {
	const formatForDisplay = useFormatForDisplay();
	const isHydrated = useHydrated();

	// The server can't tell the platform, so the first render uses the Windows label.
	return formatForDisplay(rootHotkeys.search, isHydrated ? {} : { platform: "windows" });
}
