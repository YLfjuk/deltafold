import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { useStore } from "@tanstack/react-store";
import { RootProvider } from "fumadocs-ui/provider/tanstack";

import { useEffect } from "react";
import type { PropsWithChildren } from "react";

import { useWebMcpTools } from "@/features/web-mcp";
import { Cheatsheet } from "./cheatsheet";
import { RootHotkeys } from "./hotkeys";
import { hotkeyPreferences } from "./preferences";
import { searchHotkeyLabels } from "./search";

export function RootLayout(props: PropsWithChildren) {
	const { children } = props;

	const singleKeyShortcuts = useStore(hotkeyPreferences, (state) => state.singleKeyShortcuts);

	useEffect(() => hotkeyPreferences.actions.load(), []);
	useWebMcpTools();

	return (
		<RootProvider search={{ hotKey: searchHotkeyLabels }} theme={{ hotKey: false }}>
			<HotkeysProvider
				defaultOptions={{ hotkey: { requireReset: true } }}
				suspendCharacterKeys={!singleKeyShortcuts}
			>
				<RootHotkeys />
				{children}
				<Cheatsheet />
			</HotkeysProvider>
		</RootProvider>
	);
}
