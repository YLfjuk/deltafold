import { ENV } from "varlock/env";

export type Env = typeof ENV.VITE_DEPLOY_ENV;

export const envConfig = {
	deployment: import.meta.env.DEV ? "development" : ENV.VITE_DEPLOY_ENV,
	siteUrl: ENV.VITE_SITE_URL,
} as const;
