import { Result } from "effect";

import type { ReactNode } from "react";

import type { History } from "deltafold";
import type { UpgradeGuide } from "./guide";
import { routeChoices, routePolicies, upgradeGuide } from "./guide";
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
	const routes =
		Result.isFailure(result) && result.failure._tag === "deltafold/UnknownRoute"
			? result.failure.candidates.map((candidate) => candidate.id)
			: routeChoices(entry, selection.from, selection.to);
	// A route belongs to one pair of versions, so other changes drop it.
	const base = {
		package: entry.id,
		from: selection.from,
		to: selection.to,
		...(selection.policy === undefined ? {} : { policy: selection.policy }),
	};

	function handlePackage(id: string) {
		const next = findGuidePackage(id);

		if (next === undefined) return;

		const nextVersions = versionsOf(next);
		onChange({ package: id, from: nextVersions[0] ?? "", to: nextVersions.at(-1) ?? "" });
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
			<div className={"grid gap-3 sm:grid-cols-4"}>
				<Field label={"Package"}>
					<select
						className={"rounded-md border bg-background px-2 py-1.5 font-mono text-sm"}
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
				<Field label={"Route policy"}>
					<select
						className={"rounded-md border bg-background px-2 py-1.5 font-mono text-sm"}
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
					<div className={"sm:col-span-4"}>
						<Field label={"Route"}>
							<select
								className={
									"rounded-md border bg-background px-2 py-1.5 font-mono text-sm"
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
								<option value={""}>picked by the route policy</option>
								{routes.map((route) => (
									<option key={route} value={route}>
										{route}
									</option>
								))}
							</select>
						</Field>
					</div>
				)}
			</div>
			{entry.example && (
				<p className={"text-sm text-muted-foreground"}>
					@acme/widgets is a made-up package. Its history declares three versions and a
					shortcut from 1.0.0 to 2.0.0, so the route policy changes the guide.
				</p>
			)}
			<p role={"status"} className={"sr-only"}>
				{Result.isSuccess(result)
					? summaryOf(result.success)
					: failureOf(result.failure, selection)}
			</p>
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
						className={"prose prose-sm"}
						dangerouslySetInnerHTML={{ __html: result.success.html }}
					/>
				</div>
			) : (
				<p className={"rounded-lg border bg-card p-4 text-sm"}>
					{failureOf(result.failure, selection)}
				</p>
			)}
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
		<label className={"flex flex-col gap-1.5 text-sm font-medium"}>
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
			className={"rounded-md border bg-background px-2 py-1.5 font-mono text-sm"}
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

function summaryOf(guide: UpgradeGuide): string {
	const count = guide.actions.length;

	if (count === 0) return `No actions run between ${guide.from} and ${guide.to}.`;

	return `The guide from ${guide.from} to ${guide.to} has ${count} ${count === 1 ? "action" : "actions"}.`;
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
		case "deltafold/UnknownRoute":
			return `No route between these versions has the identifier "${error.route}". Pick one of the listed routes.`;
		default:
			return error.message;
	}
}
