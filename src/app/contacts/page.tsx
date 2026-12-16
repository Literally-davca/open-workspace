"use client";

import { AppPage } from "@/plugins/app-pages";
import { AppPageGate } from "@/plugins/app-page-gate";

export default function ContactsRoutePage() {
	return (
		<AppPageGate app="app-contacts">
			<AppPage app="app-contacts" page="contacts" />
		</AppPageGate>
	);
}
