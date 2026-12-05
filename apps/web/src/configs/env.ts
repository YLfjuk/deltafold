// Deployments set VITE_SITE_URL to the public origin. Local builds use the portless address.
const siteUrl: string | undefined = import.meta.env["VITE_SITE_URL"];

export const envConfig = {
	siteUrl: siteUrl ?? "https://deltafold.localhost",
} as const;
