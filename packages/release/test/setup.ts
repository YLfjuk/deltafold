import { setup as setupAttest } from "@ark/attest";

export { teardown } from "@ark/attest";

export const setup = () => {
	setupAttest({ checker: "tsgo", shouldFormat: false });
};
