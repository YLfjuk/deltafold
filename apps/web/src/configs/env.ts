const deployEnv: string | undefined = import.meta.env["VITE_DEPLOY_ENV"];
const isPreview = deployEnv === "preview";
const siteUrl: string | undefined = import.meta.env["VITE_SITE_URL"];

export const envConfig = {
	deployment:
		import.meta.env.DEV || deployEnv === "development"
			? "development"
			: isPreview
				? "preview"
				: "production",
	siteUrl: siteUrl ?? "https://deltafold.localhost",
} as const;
