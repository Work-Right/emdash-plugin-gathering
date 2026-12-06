/**
 * Admin entry (`adminEntry` in the descriptor): page components by path
 * and widgets by id. Paths and ids must match `src/admin-config.ts`.
 */
import type { PluginAdminExports } from "emdash";

import { BroadcastsPage } from "./broadcasts.js";
import { ContentPage } from "./content.js";
import { FormBuilderPage } from "./form-builder.js";
import { InvitesPage } from "./invites.js";
import { RegistrationsPage } from "./registrations.js";
import { WhosComingPage } from "./whos-coming.js";
import { RegistrationsWidget } from "./widget.js";

export const pages: PluginAdminExports["pages"] = {
	"/invites": InvitesPage,
	"/registrations": RegistrationsPage,
	"/form": FormBuilderPage,
	"/broadcasts": BroadcastsPage,
	"/content": ContentPage,
	"/whos-coming": WhosComingPage,
};

export const widgets: PluginAdminExports["widgets"] = {
	registrations: RegistrationsWidget,
};
