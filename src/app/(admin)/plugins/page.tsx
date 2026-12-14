"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLanguage } from "@/components/language-provider";
import { Alert, Badge, EmptyState, List, ListRow, PageHeader, Panel, SkeletonRows, Switch } from "@/design-system";
import { PluginSlot } from "@/plugins/plugin-slot";
import { changePlugin, fetchPlugins } from "./utils";

export default function PluginsPage() {
	const { t } = useLanguage();
	const queryClient = useQueryClient();
	const plugins = useQuery({ queryKey: ["admin-plugins"], queryFn: fetchPlugins });
	const change = useMutation({
		mutationFn: changePlugin,
		onSuccess: (data) => {
			queryClient.setQueryData(["admin-plugins"], data);
			return queryClient.invalidateQueries({ queryKey: ["plugins"] });
		},
	});

	const error = change.error?.message ?? (plugins.isError ? t("plugins.loadFailed") : null);
	const builtPlugins = (plugins.data?.plugins ?? []).filter((plugin) => plugin.inBuild);

	return (
		<div className="space-y-6">
			<PageHeader title={t("plugins.title")} description={t("plugins.description")} />
			{error && <Alert tone="danger" role="alert">{error}</Alert>}
			{plugins.isPending && <SkeletonRows />}
			{!plugins.isPending && builtPlugins.length === 0 && (
				<Panel>
					<EmptyState>{t("plugins.empty")}</EmptyState>
				</Panel>
			)}
			<List>
				{builtPlugins.map((plugin) => {
					const toggleable = plugin.kind === "feature" || plugin.kind === "app";
					return (
						<ListRow key={plugin.id} className="items-start justify-between gap-4">
							<div className="min-w-0 space-y-1.5">
								<div>
									<div className="flex flex-wrap items-center gap-2">
										<p className="font-medium text-fg">{plugin.name}</p>
										<Badge>{plugin.kind}</Badge>
									</div>
									{plugin.description && <p className="text-sm text-fg-muted">{plugin.description}</p>}
									<p className="text-xs text-fg-muted">{t("plugins.version", { version: plugin.version })}</p>
								</div>
								{plugin.missing.length > 0 && (
									<Alert tone="warning">
										<p className="font-medium">{t("plugins.missing")}</p>
										{plugin.missing.map((message) => <p key={message}>{message}</p>)}
									</Alert>
								)}
								{plugin.requires.length > 0 && (
									<p className="text-xs text-fg-muted">{t("plugins.requires")} {plugin.requires.join(", ")}</p>
								)}
							</div>
							<div className="flex shrink-0 items-center gap-3">
								{toggleable ? (
									<Switch
										checked={plugin.enabled}
										disabled={change.isPending || !!plugin.required}
										onCheckedChange={(enabled) => change.mutate({ id: plugin.id, action: enabled ? "enable" : "disable" })}
										aria-label={t("plugins.toggle", { name: plugin.name })}
									/>
								) : (
									<Badge>{t("plugins.inBuild")}</Badge>
								)}
							</div>
						</ListRow>
					);
				})}
			</List>
			<PluginSlot name="admin.page" />
		</div>
	);
}
