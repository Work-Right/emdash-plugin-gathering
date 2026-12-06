/** Small shared pieces for the admin pages. Layout comes from kumo; announcements use ARIA live regions. */
import { Banner, Button, Loader } from "@cloudflare/kumo";
import { ArrowDown, ArrowUp } from "@phosphor-icons/react";
import * as React from "react";

import { ROLE, useRole } from "./api.js";

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
	return (
		<div className="flex items-center justify-between gap-4">
			<div>
				<h1 className="text-2xl font-semibold">{title}</h1>
				{description ? <p className="text-kumo-subtle mt-1 text-sm">{description}</p> : null}
			</div>
			{actions ? <div className="flex items-center gap-2">{actions}</div> : null}
		</div>
	);
}

/** An error, announced to screen readers. */
export function ErrorBanner({ message, action }: { message: string | null; action?: React.ReactNode }) {
	if (!message) return null;
	return (
		<div role="alert">
			<Banner variant="error" description={message} action={action} />
		</div>
	);
}

/** A success or progress note, announced politely. Always rendered so the live region exists. */
export function StatusNote({ message }: { message: string | null }) {
	return (
		<div role="status" aria-live="polite">
			{message ? <Banner variant="secondary" description={message} /> : null}
		</div>
	);
}

export function Loading() {
	return (
		<div className="flex items-center justify-center py-12">
			<Loader />
		</div>
	);
}

export function EmptyState({ title, description }: { title: string; description?: string }) {
	return (
		<div className="rounded-lg border border-dashed p-8 text-center">
			<p className="font-medium">{title}</p>
			{description ? <p className="text-kumo-subtle mt-1 text-sm">{description}</p> : null}
		</div>
	);
}

const ROLE_NAME: Record<number, string> = { [ROLE.ADMIN]: "Admins", [ROLE.EDITOR]: "Editors and Admins" };

/**
 * EmDash lists plugin pages for every admin user, whatever their role, and
 * leaves access to the routes. This shows an explanation instead of tools
 * the routes would refuse with 403.
 */
export function RequireRole({ min, what, children }: { min: number; what: string; children: React.ReactNode }) {
	const { role, loading } = useRole();
	if (loading) return <Loading />;
	if (role === null || role < min) {
		return (
			<div role="alert">
				<Banner variant="alert" title="You don't have access to this page" description={`Only ${ROLE_NAME[min] ?? "Admins"} can ${what}.`} />
			</div>
		);
	}
	return <>{children}</>;
}

/** Keyboard-operable reordering: two buttons named for the item. */
export function MoveButtons({ name, first, last, onMove, disabled }: { name: string; first: boolean; last: boolean; onMove: (direction: "up" | "down") => void; disabled?: boolean }) {
	return (
		<div className="flex items-center gap-1">
			<Button variant="ghost" shape="square" aria-label={`Move ${name} up`} disabled={disabled || first} onClick={() => onMove("up")}>
				<ArrowUp aria-hidden="true" />
			</Button>
			<Button variant="ghost" shape="square" aria-label={`Move ${name} down`} disabled={disabled || last} onClick={() => onMove("down")}>
				<ArrowDown aria-hidden="true" />
			</Button>
		</div>
	);
}

/** Local date-time for tables. */
export function formatDateTime(iso: string | null | undefined): string {
	if (!iso) return "";
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
