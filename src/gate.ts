export interface Gate {
	open: boolean;
	/** ISO timestamp, or null when no usable deadline is set. */
	closesAt: string | null;
	reason: "open" | "latePass" | "closed";
}

/**
 * Whether a visitor may still confirm or edit a registration. Fails open: a
 * missing or unparsable deadline never locks people out. A late pass lifts
 * a passed deadline for one person. Declines are not gated (callers skip this).
 */
export function registrationGate(args: { deadline: string | null; now: Date; latePass: boolean }): Gate {
	const ms = args.deadline ? Date.parse(args.deadline) : Number.NaN;
	if (Number.isNaN(ms)) return { open: true, closesAt: null, reason: "open" };
	const closesAt = new Date(ms).toISOString();
	if (args.now.getTime() <= ms) return { open: true, closesAt, reason: "open" };
	if (args.latePass) return { open: true, closesAt, reason: "latePass" };
	return { open: false, closesAt, reason: "closed" };
}
