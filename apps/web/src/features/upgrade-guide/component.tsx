import { Result } from "effect";

import { useId } from "react";
import type { ReactNode } from "react";

import type { History } from "deltafold";
import type { UpgradeGuide } from "./guide";
import { routeChoices, routePolicies, upgradeGuide } from "./guide";
import type { GuidePackage } from "./packages";
import { findGuidePackage, guidePackages, versionsOf } from "./packages";
import type { ParsedSelection, Selection } from "./selection";

type Props = {
	parsed: ParsedSelection;
	onChange: (selection: Selection) => void;
};

export function UpgradeCalculator(props: Props) {
	const { parsed, onChange } = props;
	const { entry, selection, notices } = parsed;

	const versions = versionsOf(entry);
	const result = upgradeGuide(entry, selection);
	const routes = routeOptions(entry, selection, result);
	const routeError =
		Result.isFailure(result) &&
		(result.failure._tag === "deltafold/AmbiguousRoute" ||
			result.failure._tag === "deltafold/UnknownRoute");
	const id = useId();
	// A route belongs to one pair of versions, so other changes drop it.
	const base = {
		package: entry.id,
		from: selection.from,
		to: selection.to,
		...(selection.policy === undefined ? {} : { policy: selection.policy }),
	};

	function handlePackage(packageId: string) {
		const next = findGuidePackage(packageId);

		if (next === undefined) return;

		const nextVersions = versionsOf(next);
		onChange({
			package: packageId,
			from: nextVersions[0] ?? "",
			to: nextVersions.at(-1) ?? "",
		});
	}

	return (
		<div className={"flex flex-col gap-6"}>
			{notices.length > 0 && (
				<ul className={"flex flex-col gap-1 rounded-lg border bg-card p-4 text-sm"}>
					{notices.map((notice) => (
						<li key={notice}>{notice}</li>
					))}
				</ul>
			)}
			<p role={"status"} className={"sr-only"}>
				{Result.isSuccess(result)
					? summaryOf(result.success)
					: failureOf(result.failure, selection)}
			</p>
			{/* The options stay in view beside a long guide, while the page itself scrolls. */}
			<div className={"grid gap-6 lg:grid-cols-4 lg:gap-10"}>
				<section
					aria-labelledby={`${id}-options`}
					className={"lg:sticky lg:top-20 lg:self-start"}
				>
					<h2 id={`${id}-options`} className={"sr-only"}>
						Options
					</h2>
					<div className={"grid gap-3 sm:grid-cols-2 lg:grid-cols-1"}>
						<Field label={"Package"}>
							<select
								className={
									"w-full min-w-0 rounded-md border bg-background px-2 py-1.5 font-mono text-sm"
								}
								value={entry.id}
								onChange={(event) => handlePackage(event.target.value)}
							>
								{guidePackages.map((option) => (
									<option key={option.id} value={option.id}>
										{option.example
											? `${option.package.name} (example)`
											: option.package.name}
									</option>
								))}
							</select>
						</Field>
						<div className={"grid grid-cols-2 gap-2"}>
							<Field label={"From"}>
								<VersionSelect
									value={selection.from}
									versions={versions}
									onChange={(from) => onChange({ ...base, from })}
								/>
							</Field>
							<Field label={"To"}>
								<VersionSelect
									value={selection.to}
									versions={versions}
									onChange={(to) => onChange({ ...base, to })}
								/>
							</Field>
						</div>
						<Field label={"Route policy"}>
							<select
								className={
									"w-full min-w-0 rounded-md border bg-background px-2 py-1.5 font-mono text-sm"
								}
								value={selection.policy ?? ""}
								onChange={(event) =>
									onChange({
										package: entry.id,
										from: selection.from,
										to: selection.to,
										...policyOf(event.target.value),
									})
								}
							>
								<option value={""}>none</option>
								{routePolicies.map((policy) => (
									<option key={policy} value={policy}>
										{policy}
									</option>
								))}
							</select>
						</Field>
						{(routes.length > 1 || selection.route !== undefined) && (
							<Field label={"Route"}>
								<select
									aria-describedby={routeError ? `${id}-error` : undefined}
									aria-invalid={routeError}
									className={
										"w-full min-w-0 rounded-md border bg-background px-2 py-1.5 font-mono text-sm"
									}
									value={
										selection.route !== undefined &&
										routes.includes(selection.route)
											? selection.route
											: ""
									}
									onChange={(event) =>
										onChange(
											event.target.value === ""
												? base
												: { ...base, route: event.target.value },
										)
									}
								>
									<option value={""}>use route policy</option>
									{routes.map((route) => (
										<option key={route} value={route}>
											{route}
										</option>
									))}
								</select>
							</Field>
						)}
					</div>
				</section>
				<section
					aria-labelledby={`${id}-guide`}
					className={"flex min-w-0 flex-col gap-3 lg:col-span-3"}
				>
					<h2 id={`${id}-guide`} className={"sr-only"}>
						Guide
					</h2>
					{Result.isSuccess(result) ? (
						<div className={"flex flex-col gap-3 rounded-lg border bg-card p-4"}>
							<p className={"font-mono text-xs text-muted-foreground"}>
								route {result.success.route}
							</p>
							{result.success.actions.length === 0 && (
								<p className={"text-sm text-muted-foreground"}>
									No actions run between these versions.
								</p>
							)}
							<div
								className={"prose prose-sm max-w-none"}
								dangerouslySetInnerHTML={{ __html: result.success.html }}
							/>
						</div>
					) : (
						<p id={`${id}-error`} className={"rounded-lg border bg-card p-4 text-sm"}>
							{failureOf(result.failure, selection)}
						</p>
					)}
				</section>
			</div>
		</div>
	);
}

type FieldProps = {
	label: string;
	children: ReactNode;
};

function Field(props: FieldProps) {
	const { label, children } = props;

	return (
		<label className={"flex min-w-0 flex-col gap-1 text-sm font-medium"}>
			{label}
			{children}
		</label>
	);
}

type VersionSelectProps = {
	value: string;
	versions: ReadonlyArray<string>;
	onChange: (version: string) => void;
};

function VersionSelect(props: VersionSelectProps) {
	const { value, versions, onChange } = props;

	return (
		<select
			className={
				"w-full min-w-0 rounded-md border bg-background px-2 py-1.5 font-mono text-sm"
			}
			value={value}
			onChange={(event) => onChange(event.target.value)}
		>
			{versions.map((version) => (
				<option key={version} value={version}>
					{version}
				</option>
			))}
		</select>
	);
}

function policyOf(value: string): { readonly policy?: History.RoutePolicy } {
	const policy = routePolicies.find((candidate) => candidate === value);
	return policy === undefined ? {} : { policy };
}

/** The routes the route select lists. A selected route stays listed when no other route connects the versions. */
function routeOptions(
	entry: GuidePackage,
	selection: Selection,
	result: Result.Result<UpgradeGuide, History.ResolveError>,
): ReadonlyArray<string> {
	if (Result.isFailure(result) && result.failure._tag === "deltafold/UnknownRoute") {
		return result.failure.candidates.map((candidate) => candidate.id);
	}

	const choices = routeChoices(entry, selection.from, selection.to);

	return choices.length === 0 && Result.isSuccess(result) && selection.route !== undefined
		? [result.success.route]
		: choices;
}

/** Names the route, so a change of route with the same number of actions is announced too. */
function summaryOf(guide: UpgradeGuide): string {
	const count = guide.actions.length;

	if (count === 0) {
		return `No actions run between ${guide.from} and ${guide.to} on route ${guide.route}.`;
	}

	return `The guide from ${guide.from} to ${guide.to} on route ${guide.route} has ${count} ${count === 1 ? "action" : "actions"}.`;
}

/** Route errors point at the form controls. Other errors keep the resolver's message. */
function failureOf(error: History.ResolveError, selection: Selection): string {
	switch (error._tag) {
		case "deltafold/AmbiguousRoute": {
			const routes = `${error.candidates.length} routes connect ${error.from} and ${error.to}`;

			return selection.policy === undefined
				? `${routes}. Pick a route, or a route policy that prefers one of them.`
				: `${routes}, and the ${selection.policy} policy rates them the same. Pick a route, or another route policy.`;
		}
		case "deltafold/UnknownRoute": {
			return `No route between these versions has the identifier "${error.route}". Pick one of the listed routes.`;
		}
		default: {
			return error.message;
		}
	}
}
