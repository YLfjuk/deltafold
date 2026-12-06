import { Link } from "@tanstack/react-router";

import { siteConfig } from "@/configs/site";
import { DocumentLayout } from "@/layouts/document";
import { docsPackages, latestSnapshot } from "@/lib/docs";

export function About(props: { description: string }) {
	const { description } = props;

	return (
		<DocumentLayout title={`About ${siteConfig.name}`} description={description}>
			<p>
				{siteConfig.name} models a package's version history: its versions, the changes
				between them, and the migrations that connect them. From those declarations it plans
				the route between two versions, runs the migration handlers you supply, and renders
				changelogs and upgrade guides. It is written in TypeScript and builds on Effect.
			</p>
			<h2>Packages</h2>
			<ul>
				{docsPackages.map(({ folder, name, description: summary }) => (
					<li key={folder}>
						<Link
							to={"/docs/$"}
							params={{
								_splat: `packages/${folder}/versions/${latestSnapshot(folder) ?? "next"}`,
							}}
						>
							<code>{name}</code>
						</Link>
						: {summary}
					</li>
				))}
			</ul>
			<h2>License</h2>
			<p>
				{siteConfig.name} is free and open source under the{" "}
				<a href={`${siteConfig.repositoryUrl}/blob/main/LICENSE`}>MIT license</a>. Its
				source, issues, and releases are on <a href={siteConfig.repositoryUrl}>GitHub</a>.
			</p>
			<h2>This site</h2>
			<p>
				The site holds the docs of each package version, a{" "}
				<Link to={"/playground"}>playground</Link>, an{" "}
				<Link to={"/upgrade"}>upgrade calculator</Link>, the{" "}
				<Link to={"/changelog"}>changelog</Link>, and the <Link to={"/blog"}>blog</Link>.
				Agents can read <a href={"/llms.txt"}>/llms.txt</a> or connect to the MCP server at{" "}
				<code>/api/mcp</code>.
			</p>
		</DocumentLayout>
	);
}
