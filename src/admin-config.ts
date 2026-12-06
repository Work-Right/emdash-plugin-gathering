import type { PluginAdminPage, PluginDescriptor } from "emdash";

type DashboardWidget = NonNullable<PluginDescriptor["adminWidgets"]>[number];

/**
 * The plugin's admin pages and dashboard widget. Paths must match the keys
 * of `pages` / `widgets` exported from `src/admin/index.tsx`.
 *
 * EmDash lists plugin pages for every admin user whatever their role
 * (verified against 1.7.0's Sidebar and router), so each page checks the
 * role itself; the routes enforce it either way.
 */
const GROUP = "Gathering";

export const ADMIN_PAGES: PluginAdminPage[] = [
	{ path: "/invites", label: "Invites", icon: "users", group: GROUP },
	{ path: "/registrations", label: "Registrations", icon: "list", group: GROUP },
	{ path: "/form", label: "Registration form", icon: "document", group: GROUP },
	{ path: "/broadcasts", label: "Broadcasts", icon: "bell", group: GROUP },
	{ path: "/content", label: "Invite-only content", icon: "image", group: GROUP },
	{ path: "/whos-coming", label: "Who's coming", icon: "star", group: GROUP },
];

export const ADMIN_WIDGETS: DashboardWidget[] = [{ id: "registrations", title: "Registrations", size: "third" }];
