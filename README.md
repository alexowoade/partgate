# PartGate

**A Jira repair ticket cannot close until the replacement part is proven genuine and a second person has signed off.**

PartGate is an Atlassian Forge app for aircraft maintenance, repair, and overhaul (MRO) teams. It adds a Jira workflow validator that blocks a repair ticket from closing when the part:

- reuses a serial number already installed on another repair (a classic counterfeit signal),
- comes from an unknown, flagged, or suspended supplier,
- belongs to a batch under recall quarantine,
- is from an expired lot, or
- has not been signed off by a second person, or the details changed after the sign-off.

The rules aren't aviation-specific, so the same gate works for any regulated repair where parts must be traceable, such as medical-device service and industrial field maintenance.

Every repair that passes gets a SHA-256 receipt appended to a hash chain. The receipt is also posted on the ticket as a witness comment, so any later rewrite of app storage is detectable. Auditors can verify an exported evidence pack offline with one command.

The AI side (a Rovo agent, 10 MCP tools, and a Rovo skill) can investigate, extract part details from messy notes, find who could inspect a repair and which goals it puts at risk, and draft escalations. It **cannot** approve anything. The decision stays in deterministic code and with a human.

Marketplace listing (pending approval): https://marketplace.atlassian.com/apps/1845498095

Judges install the preview copy here: https://developer.atlassian.com/console/install/2c4b0b42-e213-471c-8645-7437379859d9?signature=AYABeGy4h%2FVIqSnJ6asO9HQ58uAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2gMwofTb67fVo5g7evmqPAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJvbZnAZEWqvEm8MowIBEIA7%2Fuaf1MYz1Dr%2Fa41JMtHnV9wbeBv9dZPdWpfT0rA3WWIHk1Xq%2FjJiF4vNIUFH3nKGQ8eDm813J5pEdkgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFIPrL4pW95uEFODlY5IBNVAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMfLdrXrY562spfk21AgEQgDsnwujulaWqOpFO8fPqep7tQaCpmK16jUxo9GbR9kBoYI8DTIjosBOH5yJB0zeUfftBVus8w3hapQQbaAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbv6j8gZF%2F8QVu6K%2BoDRU7MAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyESHmcjdzXOkd2f4ICARCAOwkPdnBpPdcljUNrmww0FhewzdVnJ8D1e4D6KfQn5frqb3%2B0QESU9L%2BHBBr1uWFi6WwuESvD5IuX80yDAgAAAAAMAAAQAAAAAAAAAAAAAAAAAC3ZxQKXTsOLBr%2BQwbYi8YT%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJvGRulOhyPRDQSBDaS57LQbCgrxolR6sx5WJS88hxsRR9wzxMcItH96TnYjP9sSXW6U3GzE5afUylKpse00NZPf2c%3D&product=jira

## Why it matters

Unapproved and counterfeit parts are a known safety problem in aviation and medical maintenance. The usual control is a paper or spreadsheet sign-off that nobody checks against the rest of the fleet. PartGate moves the control to the point where it matters: the moment someone tries to close the ticket.

## What's in the app

| Surface | Forge module | What it does |
| :--- | :--- | :--- |
| Repair Close Validator | `jira:workflowValidator` | Blocks the transition and lists the exact failure codes. Fails closed on any error. |
| PartGate Verification panel | `jira:issuePanel` | Log part details, see blockers, see who installed and who approved, sign off, re-verify the receipt, and view a Teamwork Graph audit of your other repairs. |
| Fleet Command | `jira:projectPage` | Recall blast radius by batch or supplier, enforce a quarantine, create linked `[RECALL ACTION]` tickets, warn open tickets, run a tamper drill, export the audit pack. |
| Admin | `jira:adminPage` | Supplier directory, approver-group policy, trigger scope, guided demo. |
| Early-warning trigger | `trigger` | Reads new and updated tickets, drafts a claim from the technician notes, and comments when it spots a risk before installation. |
| PartGate Investigator | `rovo:agent` | Chat agent for investigation and escalation. Opens from a button on the issue panel and Fleet Command, and can run inside Jira automation rules. |
| PartGate MCP Server | `rovo:mcp` | The same 10 tools for any MCP client and for customer-built Rovo agents, including a pre-purchase part check and a single-repair proof for outside auditors. |
| PartGate connector | `graph:connector` | Publishes verified receipts and recall advisories into Teamwork Graph for Rovo Search and Chat. Off until an admin connects it. |
| PartGate Compliance skill | `rovo:skill` | A SKILL.md procedure that tells any agent how to use the tools safely. The Investigator agent loads it too. |

## Teamwork Graph: connected context

PartGate uses Teamwork Graph to answer questions a parts check alone can't. All lookups use documented curated queries and run as the user, so results are permission-filtered.

| Question | Where | Curated query |
| :--- | :--- | :--- |
| Who could act as the independent second person? | Issue panel, `get-repair-context` tool | `atlassianTeamsBySpace` then `atlassianTeamMembers` (installer excluded). **Ask to inspect** @mentions them in a comment posted as you. |
| Which company goals does this blocked repair, or this recall, put at risk, and who owns them? | Issue panel, Fleet Command blast radius (**Notify goal owners** @mentions them on the impacted repairs), `get-repair-context` | `jiraWorkItemGoals` |
| Which repairs in this project mention parts but have no PartGate claim, and so would skip the gate? | Fleet Command, **Scan project coverage** | `jiraSpaceWorkItems`, then the deterministic note parser |
| Which of my repairs across projects are blocked? | Issue panel, `audit-repair-graph` tool | `atlassianUserReportedJiraWorkItems`, `atlassianUserAssignedJiraWorkItems` |

To see suggestions and goals in the demo, link an Atlassian team to the project and link a goal to a demo ticket. Teamwork Graph returns empty results, not errors, when nothing is linked or a scope wasn't granted.

**Prerequisite for goals:** the free, built-in **Atlassian Home for Jira Cloud** app must be enabled on the site. Without it, Jira work items can't be linked to Atlassian Goals, so "Goals at risk" and **Notify goal owners** have nothing to show.

PartGate also **writes** to Teamwork Graph through its connector, described next. Reading teams and goals and writing receipts and advisories closes the loop in both directions.

## Teamwork Graph connector

PartGate's `graph:connector` publishes its own records into Teamwork Graph, so Rovo Search, Rovo Chat, and any Rovo agent can answer "where is serial SN-1001 installed?" or "what does the BATCH-2026-Q4 recall affect?" without calling PartGate's tools. It needs no external service, so the app keeps no `external.fetch` permissions and stays Runs on Atlassian eligible.

**Turn it on**
1. Site admin: **Atlassian Administration > Apps > Sites > your site > Connected apps > PartGate > Connections**, then click **Connect**. There's no form to fill in.
2. Jira admin: on **PartGate Admin & Demo**, list the projects whose receipts may be published, tick the visibility acknowledgement, and save. Then click **Sync now**.
3. Allow **10 to 15 minutes** for Rovo Search to index new documents. On the demo site it took about 13 minutes before a search for `SN-1001` returned the receipt.

**Data scope.** Two kinds of Document objects:
- *Verified repair receipt*, one per receipt in the hash chain: part number, serial, supplier, batch, lot expiry, verification time, payload SHA-256, and chain hashes. It links to its Jira work item (`issueIdOrKeys`) and points to `/browse/<key>`.
- *Recall advisory*, one per active batch quarantine or flagged/suspended supplier: reason, date, counts, and the impacted repairs from published projects. It points to a Jira search for those repairs.

Documents never contain account IDs, ticket summaries, or descriptions.

**Permissions handling.** PartGate has no separate login to map users from, so every document is scoped to the Atlassian workspace: anyone on the site can find it. The connector declares `replicatesPermissions: false`. To keep project permissions intact, nothing is published from a project unless a Jira admin opts it in and acknowledges that visibility. Advisories only name repairs from opted-in projects.

**Sync behaviour** (`syncFidelity: mirror`, `supportsIncrementalSync: true`):
- Connecting runs a full sync.
- Each new receipt is published when its repair closes.
- Advisories update when a quarantine is enforced or cleared, or a supplier's status changes.
- **Sync now** re-runs the full sync.

Publishing never blocks a close or any other PartGate action. If Teamwork Graph is unavailable, the error is logged and the next sync catches up.

**Data deletion.**
- A cleared recall deletes its advisory.
- Removing a project from the publish list deletes its receipts on the next sync.
- Receipts are otherwise permanent, like the hash chain itself.
- Disconnecting removes everything the connector ingested; Atlassian handles this automatically.

**Customer controls:** the Connect/Disconnect button in Atlassian Administration, the per-project publish list, and **Sync now** on the PartGate admin page.

## Install and set up (about 5 minutes)

1. **Install** PartGate from the Marketplace listing (https://marketplace.atlassian.com/apps/1845498095, pending approval) or, for judges, install PartGate Judge Preview from the judge install link (https://developer.atlassian.com/console/install/2c4b0b42-e213-471c-8645-7437379859d9?signature=AYABeGy4h%2FVIqSnJ6asO9HQ58uAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2gMwofTb67fVo5g7evmqPAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJvbZnAZEWqvEm8MowIBEIA7%2Fuaf1MYz1Dr%2Fa41JMtHnV9wbeBv9dZPdWpfT0rA3WWIHk1Xq%2FjJiF4vNIUFH3nKGQ8eDm813J5pEdkgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFIPrL4pW95uEFODlY5IBNVAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMfLdrXrY562spfk21AgEQgDsnwujulaWqOpFO8fPqep7tQaCpmK16jUxo9GbR9kBoYI8DTIjosBOH5yJB0zeUfftBVus8w3hapQQbaAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbv6j8gZF%2F8QVu6K%2BoDRU7MAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyESHmcjdzXOkd2f4ICARCAOwkPdnBpPdcljUNrmww0FhewzdVnJ8D1e4D6KfQn5frqb3%2B0QESU9L%2BHBBr1uWFi6WwuESvD5IuX80yDAgAAAAAMAAAQAAAAAAAAAAAAAAAAAC3ZxQKXTsOLBr%2BQwbYi8YT%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJvGRulOhyPRDQSBDaS57LQbCgrxolR6sx5WJS88hxsRR9wzxMcItH96TnYjP9sSXW6U3GzE5afUylKpse00NZPf2c%3D&product=jira) and approve the requested scopes. The old App 1 installation link no longer works, because App 1 was submitted to Marketplace. Open any PartGate page once and click **Allow access** when prompted, so it can act on your behalf.
2. **Create a project** to try it in, for example a company-managed Software or Work Management project with key `REP`. Any template works; PartGate picks a standard issue type automatically.
3. **Load the guided demo.** Go to **Jira settings > Apps > PartGate Admin & Demo**, enter your project key, and click **Load demo scenario**. This creates 5 real tickets and lists them with what to expect. You can also do this from the project's **PartGate Fleet Command** page.
4. **Attach the validator to the Done transition.** Without this step nothing is blocked: tickets close freely on a fresh site.
   - Open the project, then **Project settings > Workflows** (company-managed) or **Jira settings > Work items > Workflows**, and edit the project's workflow.
   - Select the transition into **Done**, open **Rules** (called **Validators** in the older editor), and choose **Add validator** (or **Add rule**).
   - Choose **PartGate Repair Close Validator**.
   - Save, then **Publish** the workflow.
   - Check: moving the demo's reused-serial ticket to **Done** must now fail with `DUPLICATE_SERIAL`.

Optional settings on the admin page:

- **Approver group:** only members of this Jira group may sign off. Leave it empty to allow anyone with the Transition Issues permission.
- **Watched projects:** limit the early-warning trigger to specific projects.

## Use the tools from other AI clients (optional)

The 10 tools are available in three places, all backed by the same Forge functions and permission checks:

1. **PartGate Investigator**, the built-in Rovo agent.
2. **Your own Rovo Studio agents:** in Rovo, choose **Create agent > Add tools > Connected apps > PartGate**.
3. **External MCP clients**, such as Cursor, Claude Code, or the free MCP Inspector:
   - A site admin first turns the tools on, because external access is off by default: **Atlassian Administration > Apps > Sites > your site > Connected apps > PartGate > Tools**.
   - Add this remote MCP server URL to the client: `https://mcp.atlassian.com/forge/ce96447e-d647-4341-abac-17a829da7394`
   - Connect and approve the OAuth screen for your site. Every call runs as you, with your Jira permissions.

For a quick test without an AI subscription, run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, and paste the URL above.

### Connect from Cursor (Remote MCP)

1. **Admin prerequisite (once per site):** turn on external access to the tools in **Atlassian Administration > Apps > Sites > `<your-site>` > Connected apps > PartGate > Tools > Enable tools**.
2. In Cursor, open **Cursor > Settings > Cursor Settings > Tools & MCP > New MCP server**. This opens `~/.cursor/mcp.json`. Add:

   ```json
   {
     "mcpServers": {
       "partgate": {
         "url": "https://mcp.atlassian.com/forge/ce96447e-d647-4341-abac-17a829da7394"
       }
     }
   }
   ```

3. Save. Cursor shows **partgate** under Tools & MCP. Click it to connect, then approve the Atlassian OAuth screen for your site. No API token goes in the file.
4. Ask the Cursor agent, for example: *"Use simulate-gate to check part HYD-VALVE-44, serial SN-1001, supplier SUP-OEM-01."* Calls run as you, with your Jira permissions.

## Photo suggestion from Rovo chat

A technician can read part details from a photo instead of typing them:

1. On the ticket, click **Read a part photo with Rovo** in the PartGate panel. That opens PartGate Investigator in Rovo chat.
2. Upload a photo of the part's label or nameplate **into the chat**. Rovo can't read images attached to Jira tickets ([ROVO-388](https://jira.atlassian.com/browse/ROVO-388)), so the photo must go in the chat.
3. Rovo reads the part number, serial, and supplier (plus batch and expiry if visible), quotes what it read, and stages a **draft**.
4. Back in the panel, click **Refresh**. The draft appears with three choices: **Confirm and save claim**, **Edit before saving**, or **Discard draft**.

The draft is stored separately from the claim. The gate never reads it, and it never carries sign-off fields. Staging, ignoring, or discarding a draft leaves the ticket exactly as it was, including any sign-off. Only a person confirming the draft writes a claim, through the same save path as typing it in. If the confirmed details differ from a signed claim, a second person must sign off again. If the photo matches the logged claim, no draft is created.

## Run the agent from automation or a workflow (optional)

Rovo agents can run inside Jira automation rules. The agent's prompt has an automation mode: it asks no questions and replies in a few lines.

1. Go to **Project settings > Automation > Create rule**.
2. Trigger: **Work item transitioned** to *In Review* (or any status before Done).
3. Action: **Use Rovo agent**, choose **PartGate Investigator**, and use this prompt:
   > Check whether {{issue.key}} is ready to close. If it is blocked, include the goals at risk and who could sign off.
4. Action: **Add comment** with `{{agentResponse}}`.

Jira workflows can also trigger an agent on a transition. The validator remains the control either way: the agent only reports.

I could not test either path, because neither runs outside a real Rovo site. If PartGate's tools fail in automation because no user context is available, the agent's reply will say `PERMISSION_DENIED`. Test this before you show it in the video.

## Five-minute demo walkthrough

The demo uses two synthetic accounts, `demo-technician-01` (installer) and `demo-qa-lead-02` (QA lead), so that a single person can play the second approver.

| # | Ticket | What you see | Try this |
| :--- | :--- | :--- | :--- |
| 1 | Verified repair | READY TO CLOSE. Receipt #1 and a witness certificate comment are already there. | Click **Re-verify receipt hash**. |
| 2 | Reused serial | `DUPLICATE_SERIAL`, `MISSING_SECOND_APPROVER` | Move it to Done. The validator refuses. |
| 3 | Grey-market supplier | `FLAGGED_SUPPLIER`, `EXPIRED_PART_LOT`, `MISSING_SECOND_APPROVER` | Click **Ask PartGate Investigator**, or ask Rovo: *"Is this repair ticket ready to close?"* |
| 4 | Awaiting your sign-off | `MISSING_SECOND_APPROVER` | Look at **Who could sign off** and click **Ask to inspect**. Then click **Sign off as second person** and move it to Done. Receipt #2 is minted and a witness comment appears. Then change any field: the approval is cleared. |
| 5 | Four-eyes trap | `MISSING_SECOND_APPROVER` | Click **Sign off**. PartGate refuses because you are the installer of record. |

Then open **Fleet Command**:

1. Click **Quarantine and block fleet** for `BATCH-2026-Q4`. Ticket 1 becomes a critical field recall, and open repairs on that batch are blocked with `QUARANTINED_BATCH`. **Goals at risk** lists any goals linked to the impacted repairs.
2. Click **Create linked recall tickets**. The new `[RECALL ACTION]` tickets can close without a part claim.
3. Click **Scan project coverage** to find tickets that mention a part but were never logged in PartGate.
4. Click **Notify goal owners** under Goals at risk to @mention the owners on the impacted repairs.
5. Click **Run tamper-detection drill**. It changes one receipt in memory and shows the chain breaking at that exact sequence.
6. Click **Export audit evidence pack**, copy the JSON into `audit-pack.json`, and run:

   ```bash
   node scripts/verify-pack.mjs audit-pack.json --public-key shop.pem
   ```

   `shop.pem` is the site's Ed25519 public key. Copy it from **Cryptographic signing identity** on the PartGate admin page and save it as `shop.pem`. With the key pinned, the verifier reports `Signature: VERIFIED_PINNED` as well as `STATUS: VALID`. Without `--public-key`, it still checks the SHA-256 chain but cannot confirm which site signed it.

For a single repair, open its panel and click **Export proof for an auditor**, or call the `get-receipt-proof` tool. The proof contains that receipt plus only the later hash links, so an airline or OEM can verify it without seeing any other repair:

```bash
node scripts/verify-pack.mjs proof.json --public-key shop.pem
```

Share `shop.pem` with them once, through a channel separate from the proofs.

## Security model

PartGate's claim is that AI cannot approve a repair. These are the controls that make it true:

| Threat | Control | Where |
| :--- | :--- | :--- |
| AI or a user edits part details after a human approved them | The approval stores a SHA-256 digest of the exact claim and approver. Any change makes the gate fail with `STALE_APPROVAL`, and every save path drops the approval when content changes. | `src/core/approval.ts`, `src/forge/storage.ts` |
| AI injects an approver | Only the panel's sign-off resolver may write approval fields. All other writers have them stripped. | `savePartClaim(..., { allowApproval })` |
| Installer approves their own work | Whoever last changed the details becomes the installer of record. Self-approval is refused in the UI and blocked by the gate. Placeholder installers fail `INVALID_CLAIM_FIELDS`. | `panelResolver.ts`, `gate.ts` |
| Approver signs something different from what they saw | The sign-off request carries the claim the approver reviewed and is refused if storage has changed since. | `signOffClaim` |
| Unauthorized approver | Requires approver-group membership or Transition Issues on the issue, checked as the user. | `authz.ts` |
| Rovo or MCP reads or writes issues the user cannot access | Every issue-scoped tool checks `mypermissions` as the user first. Fleet-wide results are filtered to browsable projects and report a hidden count. | `actions.ts` |
| Comments posted under the app's authority | Escalations, recall notices, and recall tickets are created as the user. Only the app's own attestations (witness certificate and early warning) are posted as the app. | `actions.ts`, `fleetResolver.ts` |
| Two closes race on the same physical part | The serial lock is a single storage key written with `FAIL_IF_EXISTS`. Exactly one close wins and the other is blocked. | `lockSerialInLedger` |
| Concurrent writers corrupt the chain | Each chain slot is claimed with `FAIL_IF_EXISTS`, with jittered retry. No shared index arrays exist. | `appendChainedReceipt` |
| Storage outage lets a close through | The validator catches every error and blocks the transition. | `validator.ts` |
| Malformed or hostile LLM input | Identifiers are validated against a strict pattern at every trust boundary. Text inputs are length-limited. | `src/core/validation.ts` |
| Storage history is rewritten | The hash chain catches edits and deletions. Witness comments on Jira tickets catch a complete rewrite. The offline verifier needs nothing but Node.js. | `receipt.ts`, `witness.ts`, `scripts/verify-pack.mjs` |

PartGate makes no external network calls and stores everything in Forge storage. See [PRIVACY.md](PRIVACY.md).

## Architecture

```mermaid
flowchart LR
  subgraph Jira
    T[Close transition] --> V[Workflow validator]
    P[Issue panel]
    F[Fleet Command]
    A[Admin page]
    E[Issue events] --> TR[Early-warning trigger]
  end
  subgraph Rovo
    AG[PartGate Investigator agent]
    MCP[MCP tools]
    SK[Compliance skill]
  end
  subgraph Core["src/core (pure, no Forge imports)"]
    G[gate.ts rules]
    AP[approval.ts digest binding]
    R[receipt.ts hash chain]
    RC[recall.ts blast radius]
    PA[parser.ts note extraction]
  end
  V --> G
  P --> G
  F --> RC
  TR --> PA
  AG --> MCP
  SK --> MCP
  MCP -->|asUser permission check| G
  G --> AP
  V --> R
  R --> KVS[(Forge storage: one key per record)]
  V --> W[Witness comment on ticket]
  P -->|asUser| TWG[Teamwork Graph]
```

The rules engine in `src/core` is pure TypeScript with no Forge imports, so every rule is unit-tested and gives the same answer in the validator, the panel, Fleet Command, and the AI tools.

## Development

```bash
npm install
npm test            # 123 tests in 14 files (core rules, signing, storage races, authorization, photo drafts, Teamwork Graph read and write, MCP tools, demo)
npm run typecheck
npm run lint        # forge lint
forge deploy && forge install
```

Requirements: Node.js 22+ and the Forge CLI.

## Known limitations

- A Jira validator runs before the transition commits. If another validator on the same transition rejects the close afterwards, the serial lock and receipt stay in place. A retry is idempotent, so the same repair can still close, but the serial stays bound to that ticket.
- The tamper-evidence proof assumes the witness comments on Jira tickets are kept. Jira admins can delete comments.
- Approver authorization is checked when the person signs off. Removing someone from the approver group later does not revoke approvals they already gave.
- Suggested approvers come from Atlassian teams linked to the project. PartGate cannot check whether a suggested person is in the approver group; the sign-off check enforces that.
- PartGate is Jira-only by design. Writing recall bulletins to Confluence would need Confluence app compatibility, and Atlassian only allows multi-app apps on Marketplace as paid listings.
