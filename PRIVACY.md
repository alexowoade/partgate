# PartGate Privacy Policy

**Last updated:** December 2026

PartGate is an Atlassian Forge app that runs entirely on Atlassian infrastructure (Runs on Atlassian).

## Data egress
- PartGate makes no outbound calls to third-party servers, external APIs, or external AI providers.
- AI features use Atlassian Rovo inside your Atlassian site.

## What PartGate stores
All data is stored in your site's Forge app storage (`storage:app`):

- **Part claims:** part number, serial number, supplier ID, batch code, lot expiry date, and the Jira issue key.
- **People:** the Atlassian account IDs of the installer and the second-person approver, the sign-off time, and how the approver was authorized (for example, group membership).
- **Reference data:** the supplier directory, batch quarantine records, and app settings entered by Jira admins.
- **Verification records:** the serial ledger and the SHA-256 receipt chain, which contain the claim fields and account IDs listed above.

PartGate does not store names, email addresses, or ticket descriptions. Display names shown in the UI are fetched from Jira at view time.

## How PartGate uses Jira data
- PartGate reads Jira issues, user permissions, group membership, and Teamwork Graph data (work items, Atlassian teams and their members, and goals linked to work items) to evaluate repair-closure rules and to show cross-ticket context inside Jira, Rovo, and MCP clients. Teamwork Graph results are shown at view time and are not stored.
- Permission checks run as the signed-in user, so people only see repairs in projects they can already browse.
- Comments created on a user's behalf (escalations and recall notices) and recall tickets are posted as that user. Witness certificates and early warnings are posted as the PartGate app.

## Teamwork Graph connector (optional)
If a site admin connects PartGate's Teamwork Graph connector **and** a Jira admin opts projects in, PartGate publishes verified repair receipts from those projects, and active recall advisories, to your site's Teamwork Graph. Published documents contain part numbers, serials, supplier IDs, batch codes, dates, and receipt hashes. They contain no account IDs, names, or ticket text, and are visible to everyone on the site through Rovo Search and Chat. Disconnecting the connector removes all published documents.

## Retention and deletion
Uninstalling PartGate removes its access to your Jira site. Stored app data is retained and deleted under Atlassian Forge's standard data retention policy. Comments and tickets that PartGate created in Jira remain part of your Jira data.

## Contact
For privacy or support questions, open an issue in the PartGate repository or email alexowoade@gmail.com.
