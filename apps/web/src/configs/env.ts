const { DEV, VITE_DEPLOY_ENV, VITE_SITE_URL } = import.meta.env;

export const envConfig = {
	deployment: DEV ? "development" : (VITE_DEPLOY_ENV ?? "production"),
	siteUrl: VITE_SITE_URL ?? "https://deltafold.localhost",
} as const;
