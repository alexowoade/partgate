# PartGate Privacy Policy

**Last Updated:** December 2026

PartGate is a 100% native Atlassian Forge application eligible for the **Runs on Atlassian** program.

## Data Storage and Egress
- **Zero External Egress:** PartGate makes no outbound calls to third-party servers, external APIs, or external LLM providers.
- **Native Forge Storage:** Part claims, supplier registry entries, serial ledgers, and SHA-256 verification receipts are stored exclusively inside your Atlassian Forge Key-Value Store (`storage:app`).
- **Teamwork Graph & Jira Scopes:** PartGate reads Jira work items, user identifiers, and Teamwork Graph relationships strictly to evaluate deterministic repair-closure rules and display cross-ticket compliance exposure inside Jira, Rovo, and Atlassian MCP.

## Data Retention and Deletion
Uninstalling PartGate removes app access to your Jira site. Stored app data is governed by Atlassian Forge's standard data retention and deletion policies.

## Contact
For privacy or support inquiries, open an issue in the PartGate GitHub repository or email alexowoade@gmail.com.
