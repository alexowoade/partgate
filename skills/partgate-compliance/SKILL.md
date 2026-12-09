---
name: partgate-compliance
description: Deterministic repair-part provenance auditing, recall blast-radius investigation, and second-person compliance escalation for Jira Cloud via PartGate Rovo and Atlassian MCP.
---

# PartGate Compliance Investigation Skill

Use this skill whenever triaging maintenance, repair, overhaul (MRO), medical device, automotive, or regulated field-service Jira tickets governed by PartGate.

## Strict Safety Invariant
- **Investigator, never approver:** You cannot approve repairs, sign off as a second-person QA inspector, clear quarantined batches, or bypass the deterministic Forge workflow validator.
- **Zero fabrication:** Always cite exact failure codes returned by PartGate tools (`DUPLICATE_SERIAL`, `FLAGGED_SUPPLIER`, `QUARANTINED_BATCH`, `EXPIRED_PART_LOT`, `MISSING_SECOND_APPROVER`, `SELF_APPROVAL_FORBIDDEN`).

## Standard Investigation Workflow
1. **Inspect ticket gate state:** Call `check-part-gate` with `issueKey` before recommending any status transition.
2. **Stage unstructured notes (if missing):** When technician notes contain part numbers, serials, suppliers, or batch codes not yet staged, extract exact strings without guessing and call `stage-part-claim`.
3. **Check cross-ticket exposure:** Call `audit-repair-graph` (and `get-supplier-history` when a supplier is flagged or unknown) to identify sibling tickets sharing the same supplier, batch, or reused serial across Jira projects.
4. **Escalate blockers cleanly:** When `allowed: false`, call `draft-escalation` with the exact failure codes, affected serial/supplier IDs, and required human action (e.g., physical quarantine or independent QA sign-off).

## Reference
See `references/failure-codes.md` for full remediation rules per deterministic failure code.
