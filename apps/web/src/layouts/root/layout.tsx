import { RootProvider } from "fumadocs-ui/provider/tanstack";

import type { PropsWithChildren } from "react";

import { HotkeysRootProvider } from "@/lib/hotkeys";
import { Cheatsheet } from "./cheatsheet";
import { RootHotkeys } from "./hotkeys";
import { searchHotkeyLabels } from "./search";

/** Providers and hotkeys for every page. */
export function RootLayout(props: PropsWithChildren) {
	const { children } = props;

	return (
		<RootProvider search={{ hotKey: searchHotkeyLabels }} theme={{ hotKey: false }}>
			<HotkeysRootProvider>
				<RootHotkeys />
				{children}
				<Cheatsheet />
			</HotkeysRootProvider>
		</RootProvider>
	);
}
