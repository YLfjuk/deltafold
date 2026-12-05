export type Env = ImportMetaEnv["VITE_DEPLOY_ENV"];

export const envConfig = {
	deployment: import.meta.env.DEV
		? "development"
		: (import.meta.env.VITE_DEPLOY_ENV ?? "production"),
	siteUrl: import.meta.env.VITE_SITE_URL ?? "https://deltafold.localhost",
} as const;
