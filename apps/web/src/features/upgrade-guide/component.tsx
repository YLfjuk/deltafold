import { Result } from "effect";

import type { ReactNode } from "react";

import type { History } from "deltafold";
import { routePolicies, upgradeGuide } from "./guide";
import { findGuidePackage, guidePackages, versionsOf } from "./packages";

export type Selection = {
	readonly package: string;
	readonly from: string;
	readonly to: string;
	readonly policy?: History.RoutePolicy;
};

type Props = {
	selection: Selection;
	onChange: (selection: Selection) => void;
};

export function UpgradeCalculator(props: Props) {
	const { selection, onChange } = props;

	const entry = findGuidePackage(selection.package) ?? guidePackages[0];

	if (entry === undefined) return null;

	const versions = versionsOf(entry);
	const result = upgradeGuide(entry, selection);

	function handlePackage(id: string) {
		const next = findGuidePackage(id);

		if (next === undefined) return;

		const nextVersions = versionsOf(next);
		onChange({ package: id, from: nextVersions[0] ?? "", to: nextVersions.at(-1) ?? "" });
	}

	return (
		<div className={"flex flex-col gap-6"}>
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
						onChange={(from) => onChange({ ...selection, package: entry.id, from })}
					/>
				</Field>
				<Field label={"To"}>
					<VersionSelect
						value={selection.to}
						versions={versions}
						onChange={(to) => onChange({ ...selection, package: entry.id, to })}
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
			</div>
			{entry.example && (
				<p className={"text-sm text-muted-foreground"}>
					@acme/widgets is a made-up package. Its history declares three versions and a
					shortcut from 1.0.0 to 2.0.0, so the route policy changes the guide.
				</p>
			)}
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
					{result.success.command !== undefined && (
						<pre
							className={"rounded-md border bg-secondary px-3 py-2 font-mono text-xs"}
						>
							{result.success.command}
						</pre>
					)}
				</div>
			) : (
				<p className={"rounded-lg border bg-card p-4 text-sm"}>{result.failure.message}</p>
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
