import { redirect } from "next/navigation";

export default function FormsRedirectPage() {
	const target = process.env.FORM_FORGE_URL?.trim() || "https://formforge.emptypockets.eu";
	redirect(target);
}
