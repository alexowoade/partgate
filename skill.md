# PartGate MCP Skill

Use this skill to verify replacement parts, inspect supplier risk history, audit cross-project repair exposure via Atlassian Teamwork Graph, and stage repair claims in Jira before a technician attempts to close a repair ticket.

## Security Boundary
PartGate enforces a **deterministic Jira workflow validator**. Agents using this skill can investigate, audit graph exposure, stage claims, and draft escalations, but **cannot** approve repairs, override duplicate serial blocks, or bypass second-person sign-off.

## Available MCP Tools
1. `check-part-gate` (`issueKey`): Evaluates duplicate serials, supplier status, and second-person sign-off. Returns `allowed` and exact deterministic failure codes (`DUPLICATE_SERIAL`, `FLAGGED_SUPPLIER`, `MISSING_SECOND_APPROVER`, `SELF_APPROVAL_FORBIDDEN`).
2. `get-supplier-history` (`supplierId`): Returns supplier approval/flag status, prior verified ledger repairs, and live Teamwork Graph cross-ticket exposure for that supplier.
3. `audit-repair-graph` (`supplierId?`): Traverses Atlassian Teamwork Graph (`atlassianUserReportedJiraWorkItems` + `atlassianUserAssignedJiraWorkItems`) and cross-references each work item against PartGate claims to surface blocked repairs, flagged-supplier exposure, and duplicate serial reuse across Jira projects.
4. `stage-part-claim` (`issueKey`, `partNumber`, `serialNumber`, `supplierId`, `batchCode?`): Extracts and saves structured part details onto a Jira ticket for verification.
5. `draft-escalation` (`issueKey`, `summary`): Posts an advisory escalation comment on the Jira ticket for a human second-person approver.

## Recommended Agent Workflow
1. Call `stage-part-claim` when given unstructured repair notes or invoice text.
2. Call `check-part-gate` to inspect all deterministic blockers on the current ticket.
3. Call `audit-repair-graph` (optionally filtered by `supplierId`) or `get-supplier-history` to check cross-project Teamwork Graph exposure.
4. If the gate is blocked, call `draft-escalation` citing the exact failure codes so a human supervisor can review.
