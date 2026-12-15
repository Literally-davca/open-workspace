import { redirect } from "next/navigation";
import { hasAdminAccount } from "@/lib/auth/setup";
import { getEnv } from "@/lib/cloudflare";
import { isFeatureEnabled } from "@/lib/features/ep-features";

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
	const env = getEnv();
	const hasAdmin = await hasAdminAccount(env);
	if (!hasAdmin) {
		redirect("/setup");
	}
	if (await isFeatureEnabled("registrationLocked", env)) {
		redirect("/login");
	}
	redirect("/login");
}
