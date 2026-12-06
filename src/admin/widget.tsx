/** Dashboard widget: the active form's registration counts. Counts are registrant data, so Admins only. */
import { Loader } from "@cloudflare/kumo";
import * as React from "react";

import { call, messageOf, ROLE, useRole } from "./api.js";

function Counts() {
	const [state, setState] = React.useState<{ confirmed: number; declined: number } | string | null>(null);
	React.useEffect(() => {
		void (async () => {
			try {
				const res = await call<{ counts: { confirmed: number; declined: number } }>("registrations/list");
				setState(res.counts);
			} catch (e) {
				setState(messageOf(e, "Counts couldn't be loaded."));
			}
		})();
	}, []);
	if (state === null) return <Loader />;
	if (typeof state === "string") return <p className="text-kumo-subtle text-sm">{state}</p>;
	return (
		<dl className="grid grid-cols-2 gap-2">
			<div>
				<dt className="text-kumo-subtle text-sm">Confirmed</dt>
				<dd className="text-2xl font-semibold">{state.confirmed}</dd>
			</div>
			<div>
				<dt className="text-kumo-subtle text-sm">Declined</dt>
				<dd className="text-2xl font-semibold">{state.declined}</dd>
			</div>
		</dl>
	);
}

export function RegistrationsWidget() {
	const { role, loading } = useRole();
	if (loading) return <Loader />;
	if (role === null || role < ROLE.ADMIN) return <p className="text-kumo-subtle text-sm">Registration counts are visible to Admins.</p>;
	return <Counts />;
}
