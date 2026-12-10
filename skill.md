# PartGate MCP tools

PartGate exposes 10 tools through the `partgate-mcp` Rovo MCP server and the PartGate Investigator agent. The full agent procedure lives in [skills/partgate-compliance/SKILL.md](skills/partgate-compliance/SKILL.md), which is deployed as a `rovo:skill`.

## Security boundary
PartGate enforces closure with a deterministic Jira workflow validator. Agents can investigate, stage claims, and draft escalations. They **cannot** approve repairs, sign off, clear quarantines, or bypass the validator.

- Identity comes from the invocation context, never from tool inputs.
- Every issue-scoped tool checks the caller's Jira permissions first and returns `PERMISSION_DENIED` otherwise.
- Fleet-wide results only include projects the caller can browse, and report how many items were hidden.
- No tool can write approval fields or change a logged claim. `stage-part-claim` only saves a draft that a person confirms in the PartGate panel.

## Tools

| Tool | Inputs | Permission | Effect |
| :--- | :--- | :--- | :--- |
| `check-part-gate` | `issueKey` | Browse | Read-only. Returns `allowed` plus failure codes. |
| `get-repair-context` | `issueKey` | Browse | Read-only. Teamwork Graph goals linked to the repair and people in linked teams who could inspect it. |
| `stage-part-claim` | `issueKey`, `partNumber`, `serialNumber`, `supplierId?`, `batchCode?`, `lotExpiryDate?`, `sourceType?`, `sourceNote?` | Browse + Edit | Saves a draft for a person to confirm, edit, or discard in the panel. Never changes the logged claim or its sign-off. |
| `get-supplier-history` | `supplierId` | Browse (filters results) | Read-only. Supplier status, recall exposure, Teamwork Graph exposure. |
| `audit-repair-graph` | `supplierId?` | The caller's own graph | Read-only. Reported and assigned repairs with gate status. |
| `preview-recall-blast-radius` | `targetType` (BATCH or SUPPLIER), `targetValue`, `reason?` | Browse (filters results) | Read-only. Closed recalls versus open blocked repairs. |
| `verify-receipt-chain` | none | Any user | Read-only. Recomputes every SHA-256 link from GENESIS. |
| `draft-escalation` | `issueKey`, `summary` | Browse + Add Comments | Posts an advisory comment as the caller. |
| `simulate-gate` | `partNumber`, `serialNumber`, `supplierId`, `batchCode?`, `lotExpiryDate?`, `evaluationDate?` | Any user (hides issue keys from unbrowsable projects) | Read-only pre-purchase check of the part rules. Saves nothing. |
| `get-receipt-proof` | `issueKey` | Browse | Read-only. Portable proof of one repair's receipt for offline verification by outsiders. |

## Failure codes
`NO_CLAIM_LOGGED`, `INVALID_CLAIM_FIELDS`, `DUPLICATE_SERIAL`, `UNKNOWN_SUPPLIER`, `FLAGGED_SUPPLIER`, `QUARANTINED_BATCH`, `EXPIRED_PART_LOT`, `MISSING_SECOND_APPROVER`, `SELF_APPROVAL_FORBIDDEN`, `STALE_APPROVAL`. See [failure-codes.md](skills/partgate-compliance/references/failure-codes.md) for what each means and the human action it requires.

## Recommended workflow
1. `check-part-gate` on the ticket.
2. If no claim is logged, extract details from the notes or a photo uploaded in chat and call `stage-part-claim`, then ask the technician to confirm the draft in the panel.
3. Investigate blockers with `get-supplier-history`, `preview-recall-blast-radius`, or `audit-repair-graph`.
4. Call `draft-escalation` citing the exact codes so a human approver can act.
