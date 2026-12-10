# PartGate Failure Codes

| Code | Severity | Meaning | Required human action |
| :--- | :--- | :--- | :--- |
| `NO_CLAIM_LOGGED` | Blocker | No replacement-part claim exists for the issue. | Log the part details in the PartGate panel, or stage a draft with `stage-part-claim` and confirm it in the panel. |
| `INVALID_CLAIM_FIELDS` | Blocker | Part number, serial, supplier ID, or installer is missing, or the lot expiry date is not a real YYYY-MM-DD date. | Enter the values printed on the physical label. |
| `DUPLICATE_SERIAL` | Critical | This part number and serial are already bound to another verified repair. | Quarantine the part and inspect it for counterfeiting or a misread label. |
| `UNKNOWN_SUPPLIER` | Blocker | The supplier ID is not in the supplier directory. | A Jira admin vets and registers the supplier on the PartGate admin page. |
| `FLAGGED_SUPPLIER` | Critical | The supplier is FLAGGED or SUSPENDED. | Stop installation and source the part from an APPROVED supplier. |
| `QUARANTINED_BATCH` | Critical | The batch is under an active recall quarantine. | Quarantine the part and review the blast radius in Fleet Command. |
| `EXPIRED_PART_LOT` | Blocker | The lot expiry date is earlier than the evaluation date. | Discard the expired part and install in-date stock. |
| `MISSING_SECOND_APPROVER` | Blocker | No second-person sign-off is recorded. | A different authorized person inspects the part and clicks Sign off in the PartGate panel. |
| `SELF_APPROVAL_FORBIDDEN` | Critical | The approver is the installer of record. | A different person must sign off (four-eyes rule). |
| `STALE_APPROVAL` | Blocker | Part details changed after the sign-off, so the approval no longer covers them. | The approver re-inspects the current details and signs off again. |

## Who can sign off
- The approver must be a different person from the installer of record. Whoever last changed the part details is the installer of record.
- If a Jira admin set an approver group on the PartGate admin page, only members of that group can sign off. Otherwise the approver needs Transition Issues permission on the issue.
- Each sign-off is bound to a SHA-256 digest of the claim. Any later edit invalidates it.
