# Terms of Service for PartGate

Last updated: 8 December 2026

PartGate is a Forge app for Jira that gates repair job closure on part authenticity checks.

## What PartGate does

PartGate adds a workflow validator to Jira repair tickets. A ticket cannot move to Done until its part claim passes deterministic checks: the serial number is not a duplicate, the supplier is not flagged, a second person has signed off, and the verification receipt hash matches.

PartGate also provides a Rovo agent (PartGate Investigator) that investigates repair tickets and drafts escalation notes. The agent never approves or bypasses the gate. A human second-person approver is always required.

## Availability

PartGate is provided as is, without warranty of any kind. It is a hackathon entry built for Codegeist 2026.

## Data

PartGate runs entirely inside Atlassian Forge and makes no external network calls. See the Privacy Policy for details on what data it accesses and stores.

## Contact

For support or questions about PartGate, contact Alex Owoade at alexowoade@gmail.com, or open an issue on the PartGate GitHub repository.
