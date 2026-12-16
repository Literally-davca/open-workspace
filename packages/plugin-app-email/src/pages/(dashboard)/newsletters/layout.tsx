"use client";

import { newslettersFolderConfig } from "../../../system/components/messages/message-folder-configs";
import { MessageSplitLayout } from "../../../system/components/messages/message-split-layout";

export default function NewslettersLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	return (
		<MessageSplitLayout config={newslettersFolderConfig}>
			{children}
		</MessageSplitLayout>
	);
}
