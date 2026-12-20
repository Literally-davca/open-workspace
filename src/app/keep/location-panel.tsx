"use client";

import { useCallback, useEffect, useState } from "react";
import { Select } from "@/design-system";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import type { LocationReminder, NamedPlace } from "@/lib/workspace/location-reminders";
import { w1 } from "@/lib/workspace/forms-admin-i18n";

/**
 * Location reminders panel shared by Keep and Tasks. Places and reminders
 * are saved server-side; evaluation happens only on an explicit foreground
 * check (browser geolocation on click) until a native app can report
 * positions in the background — the hint says exactly that.
 */
export function LocationRemindersPanel({
	targetKind,
	targets,
}: {
	targetKind: "keep" | "task";
	targets: { id: string; title: string }[];
}) {
	const { locale } = useLanguage();
	const [open, setOpen] = useState(false);
	const [places, setPlaces] = useState<NamedPlace[]>([]);
	const [reminders, setReminders] = useState<LocationReminder[]>([]);
	const [name, setName] = useState("");
	const [radius, setRadius] = useState(200);
	const [coords, setCoords] = useState<{ latitude: number; longitude: number } | null>(null);
	const [targetId, setTargetId] = useState("");
	const [placeId, setPlaceId] = useState("");
	const [trigger, setTrigger] = useState<"arrive" | "leave">("arrive");
	const [notice, setNotice] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const res = await authFetch("/api/workspace/location-reminders");
			if (!res.ok) return;
			const data = (await res.json()) as { places: NamedPlace[]; reminders: LocationReminder[] };
			setPlaces(data.places);
			setReminders(data.reminders.filter((r) => r.targetKind === targetKind));
		} catch {
			// Panel stays empty; the module gate may be off for this user.
		}
	}, [targetKind]);

	useEffect(() => {
		if (open) void load();
	}, [open, load]);

	async function post(body: Record<string, unknown>): Promise<boolean> {
		setError(null);
		try {
			const res = await authFetch("/api/workspace/location-reminders", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const data = (await res.json().catch(() => ({}))) as { error?: string; triggered?: unknown[] };
			if (!res.ok) throw new Error(data.error || w1(locale, "location.failed"));
			if (body.action === "check") {
				const count = data.triggered?.length ?? 0;
				setNotice(count > 0 ? w1(locale, "location.triggered", { count }) : w1(locale, "location.noneTriggered"));
			}
			await load();
			return true;
		} catch (err) {
			setError(err instanceof Error ? err.message : w1(locale, "location.failed"));
			return false;
		}
	}

	function useCurrentLocation() {
		navigator.geolocation?.getCurrentPosition(
			(position) => setCoords({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
			() => setError(w1(locale, "location.failed")),
		);
	}

	const inputClass =
		"rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-amber-500";
	const buttonClass =
		"rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted disabled:opacity-40";

	return (
		<section className="mx-auto mb-6 max-w-xl rounded-2xl border border-line bg-surface p-4">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				aria-expanded={open}
				className="text-sm font-semibold text-fg"
			>
				{w1(locale, "location.title")} {open ? "▾" : "▸"}
			</button>
			{open && (
				<div className="mt-3 space-y-4">
					<p className="text-xs text-fg-muted">{w1(locale, "location.hint")}</p>
					{error && (
						<p role="alert" className="text-xs text-red-600">
							{error}
						</p>
					)}
					{notice && <p className="text-xs text-emerald-600">{notice}</p>}

					<div className="flex flex-wrap items-center gap-2">
						<input
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder={w1(locale, "location.placeName")}
							className={`${inputClass} min-w-40 flex-1`}
						/>
						<input
							type="number"
							min={25}
							max={50000}
							value={radius}
							onChange={(e) => setRadius(Number(e.target.value) || 200)}
							aria-label={w1(locale, "location.radius")}
							className={`${inputClass} w-24`}
						/>
						<button type="button" onClick={useCurrentLocation} className={buttonClass}>
							{w1(locale, "location.useCurrent")}
						</button>
						<button
							type="button"
							disabled={!name.trim() || !coords}
							onClick={() =>
								coords &&
								void post({
									action: "createPlace",
									name: name.trim(),
									latitude: coords.latitude,
									longitude: coords.longitude,
									radiusM: radius,
								}).then((ok) => ok && setName(""))
							}
							className={buttonClass}
						>
							{w1(locale, "location.addPlace")}
						</button>
					</div>
					{coords && (
						<p className="text-[11px] text-fg-muted">
							{coords.latitude.toFixed(5)}, {coords.longitude.toFixed(5)}
						</p>
					)}

					<ul className="space-y-1 text-xs text-fg-body">
						{places.map((place) => (
							<li key={place.id} className="flex items-center justify-between gap-2">
								<span>
									{place.name} · {place.radiusM} m
								</span>
								<button
									type="button"
									onClick={() => void post({ action: "deletePlace", placeId: place.id })}
									className="text-fg-muted hover:text-red-600"
								>
									{w1(locale, "location.delete")}
								</button>
							</li>
						))}
					</ul>

					<div className="flex flex-wrap items-center gap-2">
						<Select value={targetId} onChange={(e) => setTargetId(e.target.value)} className="h-9 px-1 text-xs">
							<option value="">{w1(locale, "location.target")}…</option>
							{targets.slice(0, 200).map((target) => (
								<option key={target.id} value={target.id}>
									{target.title || target.id}
								</option>
							))}
						</Select>
						<Select value={placeId} onChange={(e) => setPlaceId(e.target.value)} className="h-9 px-1 text-xs">
							<option value="">{w1(locale, "location.title")}…</option>
							{places.map((place) => (
								<option key={place.id} value={place.id}>
									{place.name}
								</option>
							))}
						</Select>
						<Select
							value={trigger}
							onChange={(e) => setTrigger(e.target.value as "arrive" | "leave")}
							className="h-9 px-1 text-xs"
						>
							<option value="arrive">{w1(locale, "location.arrive")}</option>
							<option value="leave">{w1(locale, "location.leave")}</option>
						</Select>
						<button
							type="button"
							disabled={!targetId || !placeId}
							onClick={() =>
								void post({ action: "upsertReminder", targetKind, targetId, placeId, trigger, enabled: true })
							}
							className={buttonClass}
						>
							{w1(locale, "location.save")}
						</button>
						<button
							type="button"
							onClick={() =>
								navigator.geolocation?.getCurrentPosition(
									(position) =>
										void post({
											action: "check",
											latitude: position.coords.latitude,
											longitude: position.coords.longitude,
										}),
									() => setError(w1(locale, "location.failed")),
								)
							}
							className={buttonClass}
						>
							{w1(locale, "location.checkNow")}
						</button>
					</div>

					<ul className="space-y-1 text-xs text-fg-body">
						{reminders.map((reminder) => (
							<li key={reminder.id} className="flex items-center justify-between gap-2">
								<span>
									{targets.find((t) => t.id === reminder.targetId)?.title ?? reminder.targetId} —{" "}
									{w1(locale, reminder.trigger === "arrive" ? "location.arrive" : "location.leave")}{" "}
									{places.find((p) => p.id === reminder.placeId)?.name ?? ""}
								</span>
								<button
									type="button"
									onClick={() => void post({ action: "deleteReminder", reminderId: reminder.id })}
									className="text-fg-muted hover:text-red-600"
								>
									{w1(locale, "location.delete")}
								</button>
							</li>
						))}
					</ul>
				</div>
			)}
		</section>
	);
}
