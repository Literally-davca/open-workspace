import test from "node:test";
import assert from "node:assert/strict";
import { getRolePermissions, mapOidcGroupsToRole, resolveWorkspaceRole } from "../src/lib/auth/roles.ts";
import { createMailGroup, addMailGroupMember, resolveMailGroup } from "../src/lib/email/groups.ts";
import { runExtendedDnsAudit } from "../src/lib/domains/ep-dns-audit.ts";

function createMockGroupsDb() {
	const groups = new Map();
	const members = [];
	return {
		prepare(sql) {
			const exec = (params = []) => ({
				async run() {
					if (/CREATE TABLE/i.test(sql)) return { meta: { changes: 0 } };
					if (/INSERT INTO ep_mail_groups/i.test(sql)) {
						const [id, domain_id, local_part, display_name, allow_external_senders, created_at] = params;
						groups.set(id, { id, domain_id, local_part, display_name, allow_external_senders, enabled: 1, created_at });
						return { meta: { changes: 1 } };
					}
					if (/INSERT INTO ep_mail_group_members/i.test(sql)) {
						const [id, group_id, target_address, can_send_as, created_at] = params;
						members.push({ id, group_id, target_address, can_send_as, created_at });
						return { meta: { changes: 1 } };
					}
					return { meta: { changes: 0 } };
				},
				async first() {
					if (/FROM ep_mail_groups/i.test(sql)) {
						const [domain_id, local_part] = params;
						for (const g of groups.values()) {
							if (g.domain_id === domain_id && g.local_part === local_part) return g;
						}
						return null;
					}
					return null;
				},
				async all() {
					if (/FROM ep_mail_group_members WHERE group_id = \?/i.test(sql)) {
						const [group_id] = params;
						return { results: members.filter((m) => m.group_id === group_id) };
					}
					return { results: [] };
				},
			});
			return {
				...exec([]),
				bind(...params) {
					return exec(params);
				},
			};
		},
	};
}

test("5-tier RBAC roles and Authentik OIDC group mapping", () => {
	assert.equal(resolveWorkspaceRole({ role: "admin", isPrimaryAdmin: true }), "primary_admin");
	assert.equal(resolveWorkspaceRole({ role: "admin", isPrimaryAdmin: false }), "admin");
	assert.equal(resolveWorkspaceRole({ role: "manager" }), "manager");
	assert.equal(resolveWorkspaceRole({ role: "guest" }), "guest");
	assert.equal(resolveWorkspaceRole({ role: "member" }), "user");

	assert.equal(getRolePermissions("primary_admin").canManageSystem, true);
	assert.equal(getRolePermissions("admin").canManageSystem, false);
	assert.equal(getRolePermissions("admin").canManageDomainsAndGroups, true);
	assert.equal(getRolePermissions("manager").canManageTeamShared, true);
	assert.equal(getRolePermissions("guest").canUseMail, false);
	assert.equal(getRolePermissions("guest").canUseDrive, true);

	assert.equal(
		mapOidcGroupsToRole(["ep-users", "ep-admins"], { adminGroup: "ep-admins", managerGroup: "ep-managers", guestGroup: "ep-guests" }),
		"admin",
	);
	assert.equal(
		mapOidcGroupsToRole(["ep-managers"], { adminGroup: "ep-admins", managerGroup: "ep-managers", guestGroup: "ep-guests" }),
		"manager",
	);
	assert.equal(
		mapOidcGroupsToRole(["ep-guests"], { adminGroup: "ep-admins", managerGroup: "ep-managers", guestGroup: "ep-guests" }),
		"guest",
	);
	assert.equal(
		mapOidcGroupsToRole(["random-group"], { adminGroup: "ep-admins", managerGroup: "ep-managers", guestGroup: "ep-guests" }),
		"user",
	);
});

test("1-to-N distribution groups fan-out, deduplicate, prevent self-loop, and enforce sender policy", async () => {
	const db = createMockGroupsDb();
	const group = await createMailGroup(db, {
		domainId: "dom_ep",
		localPart: "team",
		displayName: "EP Team",
		allowExternalSenders: false,
	});
	await addMailGroupMember(db, { groupId: group.id, targetAddress: "david@emptypockets.eu" });
	await addMailGroupMember(db, { groupId: group.id, targetAddress: "dev@emptypockets.eu" });
	// Self-loop member must be stripped automatically.
	await addMailGroupMember(db, { groupId: group.id, targetAddress: "team@emptypockets.eu" });

	const externalAttempt = await resolveMailGroup(db, "dom_ep", "emptypockets.eu", "team", "stranger@example.com");
	assert.equal(externalAttempt.matched, true);
	assert.equal(externalAttempt.rejected, true);

	const memberAttempt = await resolveMailGroup(db, "dom_ep", "emptypockets.eu", "team", "david@emptypockets.eu");
	assert.equal(memberAttempt.matched, true);
	assert.equal(memberAttempt.rejected, false);
	assert.deepEqual(memberAttempt.targetAddresses, ["david@emptypockets.eu", "dev@emptypockets.eu"]);
});

test("extended DNS audit produces structured Squarespace-ready checks for emptypockets.eu", async () => {
	// A fake resolver: the audit must not depend on the live DNS of a real domain.
	const txt = {
		"emptypockets.eu": [["v=spf1 mx -all"]],
		"_dmarc.emptypockets.eu": [["v=DMARC1; p=quarantine"]],
		"_mta-sts.emptypockets.eu": [["v=STSv1; id=2026121401"]],
		"_smtp._tls.emptypockets.eu": [["v=TLSRPTv1; rua=mailto:tls-rpt@emptypockets.eu"]],
	};
	const report = await runExtendedDnsAudit({
		domain: "emptypockets.eu",
		mailHost: "mail.emptypockets.eu",
		workspaceHost: "workspace.emptypockets.eu",
		resolver: {
			resolveMx: async () => [{ priority: 10, exchange: "mail.emptypockets.eu" }],
			resolve4: async () => ["203.0.113.10"],
			reverse: async () => ["mail.emptypockets.eu"],
			resolveTxt: async (name) => txt[name] ?? [],
			resolveSrv: async () => [{ priority: 0, weight: 1, port: 443, name: "workspace.emptypockets.eu" }],
			resolveCaa: async () => [{ critical: 0, issue: "letsencrypt.org" }],
		},
	});
	assert.equal(report.domain, "emptypockets.eu");
	const ids = report.checks.map((c) => c.id);
	for (const expectedId of ["mx", "mail_a", "ptr", "spf", "dmarc", "mta_sts", "tls_rpt", "caa", "srv_jmap", "srv_caldav", "srv_carddav", "srv_submission"]) {
		assert.ok(ids.includes(expectedId), `missing check ${expectedId}`);
	}
	const mxCheck = report.checks.find((c) => c.id === "mx");
	assert.equal(mxCheck?.status, "ok");
	const spfCheck = report.checks.find((c) => c.id === "spf");
	assert.equal(spfCheck?.status, "ok");
});
