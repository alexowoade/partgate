# Marketplace listing kit

Everything needed to submit PartGate as a **free** Jira Cloud app on the Atlassian Marketplace.

## Timing: read this first
Atlassian says a review usually **starts** 5 to 10 business days after submission, and approval takes 10 to 15 business days ([listing guide](https://developer.atlassian.com/platform/marketplace/creating-a-marketplace-listing/), [approval guidelines](https://developer.atlassian.com/platform/marketplace/app-approval-guidelines/)). From December 9 to the December 22 deadline there are 9 business days. Unless the Codegeist rules accept "submitted" rather than "published", approval before the deadline is unlikely. **Submit today** to keep any chance, and ask in the Codegeist forum whether a pending listing counts.

## Before you submit
1. `forge deploy -e production`, then `forge install -e production` on a test site and run the README walkthrough.
2. Create a Marketplace Partner profile: marketplace.atlassian.com > profile menu > **Manage partner account**.
3. In the developer console, open the app > **Distribution**, set it to sharing, then choose **List on Marketplace**.
4. Host the privacy policy and terms at public URLs (for example, the repository's `PRIVACY.md` and `TERMS.md` on GitHub).
5. Have a support contact ready (an email address or an issue tracker URL).
6. Keep it **free** and **Jira-only**. Apps that declare a second Atlassian app (such as Confluence) can only be listed as paid.

## Assets in this repository

| Asset | File | Required size |
| :--- | :--- | :--- |
| App logo | `marketing/logo-144.png` | 144 x 144 PNG |
| App banner | `marketing/banner-1120x548.png` | 1120 x 548 PNG |
| Source artwork | `static/icons/partgate.svg`, `marketing/banner.svg` | SVG |

Screenshots still need to be captured on a real site. Take them after loading the demo:
1. The issue panel on the reused-serial ticket, showing **CLOSE BLOCKED** and its codes.
2. The validator error when moving that ticket to Done.
3. The four-eyes record and **Who could sign off** on the "awaiting your sign-off" ticket.
4. Fleet Command after quarantining `BATCH-2026-Q4`, with the blast radius and goals at risk.
5. Rovo chat answering "Is this repair ticket ready to close?"
6. The tamper drill showing BEFORE: VALID and AFTER: TAMPER DETECTED.

Check the current screenshot and highlight-image sizes in the submission form before you export them.

## Listing text

**App name:** PartGate: Repair Part Compliance Gate

**Tagline:** Block repair tickets from closing until the part is verified and a second person signs off.

**Summary (short):**
PartGate stops counterfeit, recalled, or expired parts from being signed off in Jira. A workflow validator blocks the close until the serial, supplier, batch, and lot pass and an independent person approves.

**Highlights:**

1. **Close only when the part checks out**
   A Jira workflow validator blocks the transition when a serial was already used elsewhere, the supplier is flagged, the batch is quarantined, the lot has expired, or a second-person sign-off is missing. Every block names the exact reason.

2. **Four-eyes approval that AI can't fake**
   Sign-offs are bound to a SHA-256 digest of the exact part details. If anyone, including an AI assistant, edits the details afterwards, the approval no longer counts. Installers can never approve their own work.

3. **Recall day in one click**
   Quarantine a batch or supplier and immediately see which parts are already in service, which open repairs are now blocked, and which company goals are at risk. Create linked recall tickets for each affected repair.

**Full description:**

PartGate is a compliance gate for aircraft maintenance, repair, and overhaul (MRO) teams. Its rules aren't aviation-specific, so it works for any regulated repair where parts must be traceable, such as medical-device service and industrial field maintenance.

*What it checks before a repair can close*
- Serial reuse across repairs (a common counterfeit signal)
- Supplier status: approved, flagged, or suspended
- Batch recall quarantine
- Lot expiry date
- An independent second-person sign-off bound to the exact part details

*What you get*
- An issue panel to log parts, see blockers, sign off, and ask a qualified colleague to inspect
- Fleet Command for recall blast radius, quarantine, linked recall tickets, and coverage gaps
- A tamper-evident SHA-256 receipt chain, with witness comments on each closed ticket and an offline verifier for auditors
- PartGate Investigator, a Rovo agent that explains blockers and drafts escalations, plus MCP tools for other AI clients, including a pre-purchase part check and a single-repair proof for outside auditors
- Teamwork Graph context: goals at risk (with one-click alerts to their owners) and candidate inspectors from the teams linked to your project
- An optional Teamwork Graph connector that makes verified receipts and recall advisories searchable in Rovo Search and Chat

*Trust and data*
- Runs on Atlassian. PartGate makes no external network calls.
- AI tools check your Jira permissions and cannot approve, sign off, or bypass the validator.
- Data stays in Forge storage on your site.

**Categories:** Project management, Workflow, Security/Compliance (choose the closest options the form offers)

**Keywords:** compliance, MRO, maintenance, aviation, counterfeit parts, recall, four-eyes, audit trail, Rovo, workflow validator

**Documentation URL:** the repository README

**Privacy policy URL:** the hosted `PRIVACY.md`

**Support:** alexowoade@gmail.com

## Privacy and security tab answers
- **Data egress:** none. The app does not send data outside Atlassian.
- **Teamwork Graph connector:** optional and off by default. When an admin connects it and opts projects in, receipts and recall advisories are written to the site's own Teamwork Graph, visible to everyone on the site. No account IDs or ticket text are included.
- **Data stored:** part claim fields, Jira issue keys, Atlassian account IDs of installers and approvers, supplier and batch records, and SHA-256 receipts, all in Forge storage.
- **End-user data:** only Atlassian account IDs. No names, emails, or ticket descriptions are stored.
- **Data residency:** Forge storage, following the site's Atlassian data residency.
- **Logging:** errors only, through Forge logs. No personal data is logged beyond issue keys.
