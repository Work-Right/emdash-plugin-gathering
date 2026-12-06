/**
 * Shared setup. Admin page tests (`// @vitest-environment jsdom`) render
 * against a DOM stand-in for @cloudflare/kumo, as @emdash-cms/plugin-forms'
 * tests do: kumo's real components need the admin's runtime and styles.
 */
import * as React from "react";
import { afterEach, vi } from "vitest";

type Props = Record<string, unknown> & { children?: React.ReactNode };

function Field({ label, children }: { label?: unknown; children: React.ReactNode }) {
	return (
		<label>
			{typeof label === "string" && label ? <span>{label}</span> : null}
			{children}
		</label>
	);
}

vi.mock("@cloudflare/kumo", () => {
	const strip = ({ label: _l, description: _d, hideLabel: _h, icon: _i, variant: _v, shape: _s, size: _z, ...rest }: Props) => rest;
	const Banner = ({ title, description, action, children, variant }: Props) => (
		<div data-banner={String(variant ?? "default")}>
			{typeof title === "string" ? <strong>{title}</strong> : null}
			{description as React.ReactNode}
			{children}
			{action as React.ReactNode}
		</div>
	);
	return {
		Badge: ({ children }: Props) => <span>{children}</span>,
		Banner,
		Button: ({ children, icon, ...props }: Props) => (
			<button type="button" {...(strip(props) as React.ComponentProps<"button">)}>
				{icon as React.ReactNode}
				{children}
			</button>
		),
		Checkbox: ({ label, checked, onCheckedChange, disabled }: Props) => (
			<label>
				<input
					type="checkbox"
					aria-label={String(label)}
					checked={Boolean(checked)}
					disabled={Boolean(disabled)}
					onChange={(e) => (onCheckedChange as (c: boolean) => void)(e.target.checked)}
				/>
				{String(label)}
			</label>
		),
		Input: ({ label, value, ...props }: Props) => (
			<Field label={label}>
				<input aria-label={String(label ?? "input")} value={(value as string) ?? ""} {...(strip(props) as React.ComponentProps<"input">)} />
			</Field>
		),
		InputArea: ({ label, value, ...props }: Props) => (
			<Field label={label}>
				<textarea aria-label={String(label ?? "input")} value={(value as string) ?? ""} {...(strip(props) as React.ComponentProps<"textarea">)} />
			</Field>
		),
		Loader: () => <span role="progressbar" aria-label="Loading" />,
		Select: ({ label, value, onValueChange, items, disabled }: Props) => (
			<Field label={label}>
				<select
					aria-label={String(label ?? "select")}
					value={(value as string) ?? ""}
					disabled={Boolean(disabled)}
					onChange={(e) => (onValueChange as (v: string) => void)(e.target.value)}
				>
					{(items as Array<{ label: string; value: string }>).map((item) => (
						<option key={item.value} value={item.value}>
							{item.label}
						</option>
					))}
				</select>
			</Field>
		),
	};
});

afterEach(async () => {
	if (typeof document !== "undefined") {
		const { cleanup } = await import("@testing-library/react");
		cleanup();
	}
	vi.unstubAllGlobals();
});
