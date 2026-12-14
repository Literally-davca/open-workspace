import { redirect } from "next/navigation";
import { hasAdminAccount } from "@/lib/auth/setup";
import { getEnv } from "@/lib/cloudflare";
import { isFeatureEnabled } from "@/lib/features/ep-features";

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
	const env = getEnv();
	if ((await isFeatureEnabled("registrationLocked", env)) || (await hasAdminAccount(env))) {
		redirect("/login");
	}
	redirect("/setup");
}
