/*
 * OpenAutomate integration registry (plan phase 4): the triggers and actions
 * grouped by the module they integrate with, derived from the catalog and
 * the permission matrix in definition.ts so the grouping can never drift
 * from what the editor offers or what the executor enforces.
 *
 * Where each integration actually lives:
 * - trigger dispatch: service.ts (mail/form/drive/schedule/webhook inline,
 *   CRM/Warehouse/Tables/Accounting via the events.ts outbox + sweep)
 * - action execution: actions.ts (permission-checked per step)
 * - module hooks: the emitAutomateModuleEvent calls in each module's
 *   service layer (crm/warehouse/tables/accounting service.ts)
 */

import {
	STEP_CATALOG,
	STEP_MODULE_REQUIREMENT,
	TRIGGER_CATALOG,
	TRIGGER_MODULE_REQUIREMENT,
	type AutomateStepType,
	type AutomateTriggerType,
} from "./definition";

export type AutomateIntegration = {
	/** Workspace module id, or "external" / "core" for module-less entries. */
	moduleId: string;
	triggers: AutomateTriggerType[];
	steps: AutomateStepType[];
};

const MODULE_ORDER = [
	"mail", "forms", "drive", "tasks", "calendar", "chat",
	"crm", "warehouse", "tables", "accounting", "dashboards", "sites",
	"external", "core",
];

/** Steps with no module requirement that still reach outside OpenAutomate. */
const EXTERNAL_STEPS: AutomateStepType[] = ["http_request", "code", "notify", "ai"];

export const AUTOMATE_INTEGRATIONS: AutomateIntegration[] = MODULE_ORDER.map((moduleId) => ({
	moduleId,
	triggers: TRIGGER_CATALOG
		.filter((entry) => (TRIGGER_MODULE_REQUIREMENT[entry.type]?.moduleId ?? "core") === moduleId)
		.map((entry) => entry.type),
	steps: STEP_CATALOG
		.filter((entry) => {
			const requirement = STEP_MODULE_REQUIREMENT[entry.type];
			if (requirement) return requirement.moduleId === moduleId;
			return (EXTERNAL_STEPS.includes(entry.type) ? "external" : "core") === moduleId;
		})
		.map((entry) => entry.type),
})).filter((integration) => integration.triggers.length > 0 || integration.steps.length > 0);
