import { NextResponse } from "next/server";

export async function GET() {
	return NextResponse.json({ changed: false, mailboxIds: [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST() {
	return NextResponse.json({ changed: false, mailboxIds: [] }, { headers: { "Cache-Control": "no-store" } });
}
