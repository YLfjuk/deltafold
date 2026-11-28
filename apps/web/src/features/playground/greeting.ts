const reset = "\x1b[0m";
const bold = "\x1b[1m";
const dim = "\x1b[90m";
const cyan = "\x1b[36m";
const green = "\x1b[32m";
// The hinge facets in 24-bit color, from the dark theme.
const upper = "\x1b[38;2;249;115;22m";
const lower = "\x1b[38;2;99;102;241m";
const output = "\x1b[38;2;251;191;36m";

/** The prompt before each command line. */
export const prompt = `${green}~/workspace${reset} ${upper}$${reset} `;

const commands = ["sh migrate.sh", "cat app.json", "ls", "help"];

/** A small hinge mark, what the playground is, and commands to try. */
export const greeting = [
	`${upper} ╲${reset}        ${bold}deltafold playground${reset}`,
	`  ${output}━━━━${reset}    ${dim}A shell over an in-memory workspace.${reset}`,
	`${lower} ╱${reset}        ${dim}Nothing you run leaves this tab.${reset}`,
	"",
	`${dim}Try:${reset} ${commands.map((command) => `${cyan}${command}${reset}`).join(`${dim},${reset} `)}`,
	"",
	"",
].join("\r\n");
