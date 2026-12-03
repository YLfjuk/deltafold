import { useFormatForAria, useFormatForDisplay, useHotkey } from "@tanstack/react-hotkeys";
import type { Hotkey, HotkeyCallback, UseHotkeyChordOptions } from "@tanstack/react-hotkeys";

type Options = UseHotkeyChordOptions & { meta: { name: string } };

/**
 * Registers a hotkey shown on a control. Returns its `label`, such as "New file (N)", the
 * formatted `keys`, and `ariaKeyShortcuts` for the control.
 */
export function useDisplayedHotkey(hotkey: Hotkey, callback: HotkeyCallback, options: Options) {
	const formatForDisplay = useFormatForDisplay();
	const formatForAria = useFormatForAria();

	useHotkey(hotkey, callback, options);

	const keys = formatForDisplay(hotkey);
	return {
		label: `${options.meta.name} (${keys})`,
		keys,
		ariaKeyShortcuts: formatForAria(hotkey),
	};
}
