// The plugin on the page: a mail account is configuration, so its place's Settings show it.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { InboxIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { ACCOUNT_READ, AccountSettings } from "./account-settings.tsx";
import { AccountKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, AccountKind, {
		title: messages.message("kindTitle"),
		icon: InboxIcon,
		views: [],
		configuration: true,
		settings: { component: AccountSettings, read: ACCOUNT_READ },
	});
});
