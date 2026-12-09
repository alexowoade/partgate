# Privacy Policy for PartGate

Last updated: 8 December 2026

PartGate is a Forge app for Jira that gates repair job closure on part authenticity checks. This privacy policy explains what data PartGate accesses and stores.

## Data PartGate accesses

PartGate runs entirely inside Atlassian Forge. It accesses only the Jira data needed to perform its checks:

- Jira issue fields for repair tickets (summary, status, and custom part claim fields such as part number, serial number, supplier ID, and batch code)
- Supplier directory entries stored in Forge storage
- Serial number ledger entries stored in Forge storage

## Data PartGate stores

PartGate stores the following in Atlassian Forge storage (KVS), scoped to your Atlassian site:

- Supplier records (supplier ID, name, and flagged status)
- Serial number ledger entries (serial number and the issue it was verified on)
- Part claim records attached to Jira issues
- Verification receipts (SHA-256 hashes of the canonical claim payload)

PartGate does not store personal data beyond the Jira account IDs of users who perform second-person sign-off. It does not collect names, email addresses, or other personal information directly.

## Data egress

PartGate is 100% native Forge. It makes no calls to external servers, third-party APIs, or any service outside Atlassian Forge. No data leaves the Atlassian Cloud.

## Data retention

Data stored by PartGate remains in Forge storage for as long as the app is installed on your site. Uninstalling PartGate removes its stored data.

## Contact

For privacy questions about PartGate, contact Alex Owoade at alexowoade@gmail.com.
