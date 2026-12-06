/** Registrations: the ledger, per-registrant edits and the CSV (ported from buildtreat's RegistrationsPanel). */
import { Badge, Button, Select } from "@cloudflare/kumo";
import { DownloadSimple, PencilSimple } from "@phosphor-icons/react";
import * as React from "react";

import type { StoredForm, Registration } from "../storage.js";
import { ApiError, call, downloadResponse, messageOf, rawFetch, ROLE } from "./api.js";
import { AnswerFields, type Draft, toDraft } from "./answer-fields.js";
import { EmptyState, ErrorBanner, formatDateTime, Loading, PageHeader, RequireRole, StatusNote } from "./ui.js";

interface FormsList {
	forms: Array<{ id: string; form: StoredForm }>;
	activeFormId: string | null;
}

interface Ledger {
	formId: string;
	form: StoredForm;
	registrations: Registration[];
	counts: { confirmed: number; declined: number };
}

const who = (r: Registration) => r.handle ?? r.did;

function Editor({ form, registration, onSaved, onClose }: { form: StoredForm; registration: Registration; onSaved: (r: Registration) => void; onClose: () => void }) {
	const [draft, setDraft] = React.useState<Draft>(() => toDraft(form, registration.answers));
	const [errors, setErrors] = React.useState<Record<string, string>>({});
	const [error, setError] = React.useState<string | null>(null);
	const [saving, setSaving] = React.useState(false);

	const save = async () => {
		setSaving(true);
		setError(null);
		setErrors({});
		try {
			const res = await call<{ registration: Registration }>("registrations/edit", { did: registration.did, answers: draft });
			onSaved(res.registration);
		} catch (e) {
			if (e instanceof ApiError && e.details && typeof e.details.errors === "object" && e.details.errors) {
				setErrors(e.details.errors as Record<string, string>);
			}
			setError(messageOf(e, "Couldn't save those answers."));
		} finally {
			setSaving(false);
		}
	};

	return (
		<section aria-label={`Edit ${who(registration)}`} className="space-y-4 rounded-lg border p-4">
			<div className="flex items-center justify-between">
				<h2 className="text-lg font-semibold">Editing {who(registration)}</h2>
				<Badge variant={registration.status === "confirmed" ? "success" : "secondary"}>{registration.status === "confirmed" ? "Confirmed" : "Declined"}</Badge>
			</div>
			<p className="text-kumo-subtle text-sm">
				Your changes update their answers only. Only the guest can confirm, decline or accept an agreement.
				{registration.status === "declined" ? " They declined, so required fields can stay empty." : ""}
			</p>
			<ErrorBanner message={error} />
			<AnswerFields form={form} draft={draft} errors={errors} agreements={registration.agreements} onChange={(name, value) => setDraft((d) => ({ ...d, [name]: value }))} />
			<div className="flex gap-2">
				<Button onClick={() => void save()} disabled={saving}>
					Save answers
				</Button>
				<Button variant="outline" onClick={onClose}>
					Close
				</Button>
			</div>
		</section>
	);
}

function Registrations() {
	const [forms, setForms] = React.useState<FormsList | null>(null);
	const [formId, setFormId] = React.useState<string | null>(null);
	const [ledger, setLedger] = React.useState<Ledger | null>(null);
	const [ledgerFailed, setLedgerFailed] = React.useState(false);
	const [editing, setEditing] = React.useState<string | null>(null);
	const [error, setError] = React.useState<string | null>(null);
	const [note, setNote] = React.useState<string | null>(null);

	React.useEffect(() => {
		void (async () => {
			try {
				const list = await call<FormsList>("forms/list");
				setForms(list);
				setFormId(list.activeFormId ?? list.forms[0]?.id ?? null);
			} catch (e) {
				setError(messageOf(e, "Forms couldn't be loaded."));
				setForms({ forms: [], activeFormId: null });
			}
		})();
	}, []);

	React.useEffect(() => {
		if (!formId) return;
		let live = true;
		setLedger(null);
		setLedgerFailed(false);
		void (async () => {
			try {
				const res = await call<Ledger>("registrations/list", { formId });
				if (live) setLedger(res);
			} catch (e) {
				if (!live) return;
				setError(messageOf(e, "Registrations couldn't be loaded. Refresh to try again."));
				setLedgerFailed(true);
			}
		})();
		return () => {
			live = false;
		};
	}, [formId]);

	const download = async () => {
		if (!formId) return;
		setError(null);
		try {
			await downloadResponse(await rawFetch("registrations/export", { formId }), "registrations.csv");
		} catch (e) {
			setError(messageOf(e, "The CSV couldn't be downloaded."));
		}
	};

	if (!forms) return <Loading />;
	if (!forms.forms.length || !formId) {
		return (
			<div className="space-y-6">
				<PageHeader title="Registrations" />
				<ErrorBanner message={error} />
				<EmptyState title="No registration form yet." description="Build one on the Registration form page, then make it active." />
			</div>
		);
	}

	const editingReg = ledger?.registrations.find((r) => r.did === editing) ?? null;

	return (
		<div className="space-y-6">
			<PageHeader
				title="Registrations"
				actions={
					<Button variant="outline" icon={<DownloadSimple aria-hidden="true" />} onClick={() => void download()} disabled={!ledger}>
						Download CSV
					</Button>
				}
			/>
			{forms.forms.length > 1 ? (
				<Select
					label="Form"
					hideLabel={false}
					value={formId}
					onValueChange={(v) => v && setFormId(v)}
					items={forms.forms.map((f) => ({ label: f.id === forms.activeFormId ? `${f.form.name} (active)` : f.form.name, value: f.id }))}
				/>
			) : null}
			<ErrorBanner message={error} />
			<StatusNote message={note} />
			{ledgerFailed ? null : !ledger ? (
				<Loading />
			) : (
				<>
					<div className="flex gap-3" aria-label="Counts">
						<Badge variant="success">{`${ledger.counts.confirmed} confirmed`}</Badge>
						<Badge variant="secondary">{`${ledger.counts.declined} declined`}</Badge>
					</div>
					{editingReg ? (
						<Editor
							key={editingReg.did}
							form={ledger.form}
							registration={editingReg}
							onClose={() => setEditing(null)}
							onSaved={(r) => {
								setLedger((l) => (l ? { ...l, registrations: l.registrations.map((x) => (x.did === r.did ? r : x)) } : l));
								setNote(`Saved ${who(r)}.`);
								setEditing(null);
							}}
						/>
					) : null}
					{ledger.registrations.length === 0 ? (
						<EmptyState title="No one has registered yet." />
					) : (
						<div className="overflow-x-auto rounded-lg border">
							<table className="w-full text-sm">
								<caption className="sr-only">Registrations for {ledger.form.name}</caption>
								<thead>
									<tr className="border-b">
										<th className="p-3 text-start font-medium">Who</th>
										<th className="p-3 text-start font-medium">Status</th>
										<th className="p-3 text-start font-medium">Agreed</th>
										<th className="p-3 text-start font-medium">Updated</th>
										<th className="p-3 text-end font-medium">
											<span className="sr-only">Actions</span>
										</th>
									</tr>
								</thead>
								<tbody>
									{ledger.registrations.map((r) => (
										<tr key={r.did} className="border-b">
											<td className="p-3">
												<div>{who(r)}</div>
												{r.handle ? <div className="text-kumo-subtle font-mono text-xs">{r.did}</div> : null}
											</td>
											<td className="p-3">
												<Badge variant={r.status === "confirmed" ? "success" : "secondary"}>{r.status === "confirmed" ? "Confirmed" : "Declined"}</Badge>
											</td>
											<td className="p-3">{formatDateTime(r.agreedAt)}</td>
											<td className="p-3">{formatDateTime(r.updatedAt)}</td>
											<td className="p-3 text-end">
												<Button variant="ghost" shape="square" aria-label={`Edit ${who(r)}`} onClick={() => setEditing(r.did)}>
													<PencilSimple aria-hidden="true" />
												</Button>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</>
			)}
		</div>
	);
}

export function RegistrationsPage() {
	return (
		<RequireRole min={ROLE.ADMIN} what="see registrations">
			<Registrations />
		</RequireRole>
	);
}
