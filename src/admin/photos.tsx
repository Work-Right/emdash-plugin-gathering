/**
 * A section's private photos (ported from buildtreat's PhotoManager).
 *
 * Previews: `photos/file` is a private route, so EmDash wants the
 * `X-EmDash-Request` header and a bare <img src> can't load it. The admin
 * fetches the bytes with apiFetch and shows an object URL, revoked when
 * the thumbnail goes away. (The public site proxies photos server-side.)
 */
import { Button, Input } from "@cloudflare/kumo";
import { FloppyDisk, Trash } from "@phosphor-icons/react";
import * as React from "react";

import { call, messageOf, rawFetch, upload } from "./api.js";
import { ErrorBanner, MoveButtons, StatusNote } from "./ui.js";

export interface PhotoView {
	id: string;
	alt: string;
	width: number;
	height: number;
	contentType: string;
}

/** EmDash caps a plugin route body at 8 MiB, so that's the per-photo limit. */
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** Why a picked file can't be uploaded, or null. Checked before any request. */
export function rejectReason(file: File): string | null {
	if (!TYPES.has(file.type)) return `${file.name} isn't a JPEG, PNG or WebP.`;
	if (file.size > PHOTO_MAX_BYTES) return `${file.name} is over 8 MB.`;
	if (file.size === 0) return `${file.name} is empty.`;
	return null;
}

function Thumb({ photo, label }: { photo: PhotoView; label: string }) {
	const [src, setSrc] = React.useState<string | null>(null);
	const [failed, setFailed] = React.useState(false);
	React.useEffect(() => {
		let url: string | null = null;
		let live = true;
		void (async () => {
			try {
				const res = await rawFetch("photos/file", { id: photo.id }, "GET");
				const blob = await res.blob();
				if (!live) return;
				url = URL.createObjectURL(blob);
				setSrc(url);
			} catch {
				if (live) setFailed(true);
			}
		})();
		return () => {
			live = false;
			if (url) URL.revokeObjectURL(url);
		};
	}, [photo.id]);
	const alt = photo.alt || `${label} (no alt text yet)`;
	if (failed) return <div className="text-kumo-subtle flex h-24 w-32 items-center justify-center rounded border text-xs">Preview unavailable</div>;
	return <img src={src ?? undefined} alt={alt} width={128} height={Math.round((128 * photo.height) / photo.width) || 96} className="h-24 w-32 rounded border object-cover" />;
}

function PhotoRow({ photo, index, count, onChanged }: { photo: PhotoView; index: number; count: number; onChanged: (message: string) => void }) {
	const [alt, setAlt] = React.useState(photo.alt);
	const [error, setError] = React.useState<string | null>(null);
	const label = `photo ${index + 1}`;
	const run = async (fn: () => Promise<unknown>, done: string) => {
		setError(null);
		try {
			await fn();
			onChanged(done);
		} catch (e) {
			setError(messageOf(e));
		}
	};
	return (
		<li className="flex items-start gap-3 rounded-lg border p-3">
			<Thumb photo={photo} label={`Photo ${index + 1}`} />
			<div className="flex-1 space-y-2">
				<Input label={`Alt text for ${label}`} value={alt} placeholder="Describe the photo" onChange={(e) => setAlt(e.target.value)} />
				{!photo.alt ? <p className="text-kumo-subtle text-sm">Hidden on the site until it has alt text.</p> : null}
				<ErrorBanner message={error} />
				<div className="flex items-center gap-2">
					<Button size="sm" icon={<FloppyDisk aria-hidden="true" />} aria-label={`Save alt text for ${label}`} disabled={alt === photo.alt} onClick={() => void run(() => call("photos/alt", { id: photo.id, alt }), "Alt text saved.")}>
						Save
					</Button>
					<MoveButtons name={label} first={index === 0} last={index === count - 1} onMove={(direction) => void run(() => call("photos/move", { id: photo.id, direction }), `Moved ${label}.`)} />
					<Button
						variant="ghost"
						shape="square"
						aria-label={`Delete ${label}`}
						onClick={() => {
							if (window.confirm(`Delete ${label}? This can't be undone.`)) void run(() => call("photos/delete", { id: photo.id }), "Photo deleted.");
						}}
					>
						<Trash aria-hidden="true" />
					</Button>
				</div>
			</div>
		</li>
	);
}

export function PhotoManager({ sectionId, photos, onChanged }: { sectionId: string; photos: PhotoView[]; onChanged: () => void }) {
	const [errors, setErrors] = React.useState<string[]>([]);
	const [note, setNote] = React.useState<string | null>(null);
	const [busy, setBusy] = React.useState(false);
	// Read when a row action finishes, which can be after an upload it started before.
	const uploading = React.useRef(false);
	const inputId = React.useId();

	const pick = async (files: FileList | null) => {
		if (!files?.length) return;
		const list = [...files];
		const problems = list.map(rejectReason).filter((r): r is string => r !== null);
		const ok = list.filter((f) => rejectReason(f) === null);
		setErrors(problems);
		setNote(null);
		setBusy(true);
		uploading.current = true;
		let added = 0;
		for (const [i, file] of ok.entries()) {
			setNote(`Uploading ${i + 1} of ${ok.length}…`);
			try {
				await upload("photos/upload", { sectionId }, file);
				added++;
			} catch (e) {
				problems.push(`${file.name}: ${messageOf(e)}`);
				setErrors([...problems]);
			}
		}
		setBusy(false);
		uploading.current = false;
		setNote(added ? `Added ${added} photo${added === 1 ? "" : "s"}. Give each one alt text to show it on the site.` : null);
		if (added) onChanged();
	};

	/** A row action worked: old upload errors are done with, but not those of an upload still running. */
	const rowChanged = (message: string) => {
		if (!uploading.current) {
			setErrors([]);
			setNote(message);
		}
		onChanged();
	};

	return (
		<section className="space-y-3" aria-labelledby={`${inputId}-heading`}>
			<h3 id={`${inputId}-heading`} className="font-semibold">
				Photos
			</h3>
			<p className="text-kumo-subtle text-sm">JPEG, PNG or WebP, one file per upload, up to 8 MB each. Location and other metadata are removed when a photo is uploaded.</p>
			<div>
				<label htmlFor={inputId} className="text-sm font-medium">
					Add photos
				</label>
				<input id={inputId} type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy} className="mt-1 block text-sm" onChange={(e) => void pick(e.target.files).finally(() => (e.target.value = ""))} />
			</div>
			{errors.length ? (
				<div role="alert" className="text-kumo-danger text-sm">
					<ul className="list-disc ps-6">
						{errors.map((m, i) => (
							<li key={i}>{m}</li>
						))}
					</ul>
				</div>
			) : null}
			<StatusNote message={note} />
			{photos.length ? (
				<ul className="space-y-2">
					{photos.map((p, i) => (
						<PhotoRow key={`${p.id}:${p.alt}`} photo={p} index={i} count={photos.length} onChanged={rowChanged} />
					))}
				</ul>
			) : (
				<p className="text-kumo-subtle text-sm">No photos in this section yet.</p>
			)}
		</section>
	);
}
