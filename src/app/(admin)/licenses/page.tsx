"use client";

export default function SelfHostedLicensePage() {
	return (
		<div className="space-y-4">
			<h1 className="text-2xl font-semibold tracking-tight text-fg">Self-Hosted Open Source Edition</h1>
			<div className="rounded-2xl border border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] p-6 text-sm leading-6 text-fg-muted">
				<p>
					This instance runs the self-hosted <strong>EP Workspace</strong> fork licensed under{" "}
					<strong>GNU AGPL-3.0</strong>. All multi-user, shared mailbox, forwarding, and branding features
					are enabled out of the box with no commercial seat limits.
				</p>
			</div>
		</div>
	);
}
