import { siteConfig } from "@/configs/site";
import { DocumentLayout } from "@/layouts/document";

export function Privacy(props: { description: string }) {
	const { description } = props;

	return (
		<DocumentLayout title={"Privacy"} description={description}>
			<p>
				This site has no accounts, analytics, advertising, or tracking cookies, and it does
				not ask for personal information.
			</p>
			<h2>Stored in your browser</h2>
			<p>
				Your browser's local storage keeps two preferences on your device: the color theme
				you pick and whether single-key shortcuts are on. The site never sends them
				anywhere.
			</p>
			<h2>Requests to the site</h2>
			<p>
				Docs searches, upgrade calculator pages, and MCP calls are answered by this site,
				and its code keeps no record of them. The playground runs in your browser.
			</p>
			<p>
				The site is hosted on Vercel, which processes request data such as IP addresses and
				requested URLs to serve pages and keep the service running, as its{" "}
				<a href={"https://vercel.com/legal/privacy-policy"}>privacy policy</a> describes.
			</p>
			<h2>Other sites</h2>
			<p>
				Links to GitHub, npm, and other sites lead to services with their own privacy
				policies.
			</p>
			<h2>Questions</h2>
			<p>
				Open an issue on <a href={`${siteConfig.repositoryUrl}/issues`}>GitHub</a>.
			</p>
		</DocumentLayout>
	);
}
