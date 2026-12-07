import { siteConfig } from "@/configs/site";
import { DocumentLayout } from "@/layouts/document";

export function Contact(props: { description: string }) {
	const { description } = props;

	return (
		<DocumentLayout title={"Contact"} description={description}>
			<h2>Questions, bugs, and ideas</h2>
			<p>
				Open an issue on <a href={`${siteConfig.repositoryUrl}/issues`}>GitHub</a>. Search
				the existing issues first, since yours may already have an answer.
			</p>
			<h2>Security issues</h2>
			<p>
				Do not open a public issue for a suspected vulnerability. Report it privately, as
				the <a href={`${siteConfig.repositoryUrl}/security/policy`}>security policy</a>{" "}
				describes.
			</p>
		</DocumentLayout>
	);
}
