# PartGate Deterministic Failure Codes

| Code | Severity | Meaning | Required Human Action |
| :--- | :--- | :--- | :--- |
| `INVALID_CLAIM_FIELDS` | Blocker | Missing required part number, serial number, or supplier ID. | Technician must enter verified physical label values in the PartGate panel. |
| `DUPLICATE_SERIAL` | Critical | Serial number is already bound to another verified repair ticket in the ledger. | Physically quarantine part; inspect for counterfeit or clerical misread. |
| `FLAGGED_SUPPLIER` | Critical | Supplier is flagged or suspended in the site compliance registry. | Halt installation; source replacement from an `APPROVED` supplier. |
| `UNKNOWN_SUPPLIER` | Blocker | Supplier ID does not exist in the approved registry. | Compliance admin must vet and register supplier before closure. |
| `QUARANTINED_BATCH` | Critical | Manufacturing batch/lot is under an active recall quarantine. | Quarantine part immediately and check Fleet Command blast radius. |
| `EXPIRED_PART_LOT` | Blocker | Part lot shelf-life expiration date is earlier than evaluation date. | Discard expired part and install in-date stock. |
| `MISSING_SECOND_APPROVER` | Blocker | Independent QA / second-person sign-off has not been recorded. | Second authorized user must inspect and click Sign Off. |
| `SELF_APPROVAL_FORBIDDEN` | Critical | Approver account ID matches the installer account ID. | Enforce four-eyes separation: a different user must sign off. |
