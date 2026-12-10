# Codegeist 2026 submission kit

Draft text for the Devpost form, plus a demo video script. Edit freely, but keep the claims matched to what the app does.

**Track:** Specialized industries
**Bonus categories:** Best Rovo Agent, Best MCP App, Best Teamwork Graph Integration (and Best Marketplace Published App, submitted for listing, pending approval: https://marketplace.atlassian.com/apps/1845498095)

---

## Tagline (under 200 characters)
A Jira repair ticket can't close until the replacement part is proven genuine and a second person signs off. AI investigates; it can never approve.

## Inspiration
In aircraft maintenance, one counterfeit or recalled part can ground a fleet. Teams already track repairs in Jira, but the parts check usually happens in a spreadsheet or on paper, and nobody cross-checks it against the rest of the fleet. We wanted the check to happen at the one moment that matters: when someone tries to close the ticket. The same risk exists wherever regulated parts are replaced, such as medical-device service and industrial maintenance, and PartGate's rules apply there unchanged.

We also wanted to show how to add AI to a safety process without handing it the decision.

## What it does
PartGate adds a **Jira workflow validator** that blocks a repair ticket from closing unless:
- the serial number hasn't already been installed on another repair (a classic counterfeit signal),
- the supplier is registered and approved,
- the batch isn't under recall quarantine,
- the lot hasn't expired, and
- a **different, authorized person** has signed off on **these exact part details**.

When a repair passes, PartGate mints a SHA-256 receipt, appends it to a hash chain, and posts it on the ticket as a witness comment. Auditors export an evidence pack and verify it offline with one Node.js command.

**Fleet Command** answers the question that matters on recall day: "Which aircraft already have parts from batch X, and which open repairs are about to use them?" One click quarantines the batch, hard-blocks the open repairs, and creates linked recall tickets.

The **PartGate Investigator** Rovo agent, the **MCP server** (10 tools), and a **Rovo skill** let anyone ask "is this ticket ready to close?", turn messy technician notes into a structured claim, and draft an escalation for a human approver. The agent opens straight from a button on the ticket, and can also run inside Jira automation rules.

**Teamwork Graph** supplies the context a parts check alone can't:
- **Who could sign off:** people in the Atlassian teams linked to the project, excluding the installer. One click @mentions them to ask for an inspection.
- **Goals at risk:** company goals linked to a blocked repair, or to every repair in a recall's blast radius.
- **Coverage gaps:** tickets in the project that mention a serial, supplier, or batch but were never logged in PartGate, so they would skip the gate.
- **Cross-project exposure:** your reported and assigned repairs across Jira, with their gate status.
- **Goal owners:** one click @mentions the owner of every goal a recall puts at risk.

PartGate also **writes** to Teamwork Graph. Its connector publishes each verified receipt and each active recall advisory as a document linked to its Jira work item, so anyone can ask Rovo Search "where is serial SN-1001 installed?" without opening PartGate. Publishing is opt-in per project and never blocks a close.

Two MCP tools reach beyond Jira:
- **`simulate-gate`** lets a purchasing agent in Cursor or Claude check a part against the gate *before* it's bought.
- **`get-receipt-proof`** gives an airline or auditor a single-repair proof they verify offline, without access to the shop's Jira.

## The AI can't approve, and here is why
This is the core design decision, and we enforce it in code, not in the prompt:
- An approval stores a SHA-256 digest of the exact claim and approver. If anyone, human or AI, changes a field afterwards, the gate fails with `STALE_APPROVAL`.
- No AI tool can write approval fields. Whoever last changed the details becomes the installer of record and can't approve them.
- Every tool checks the caller's Jira permissions before reading or writing anything, and fleet-wide results only include projects the caller can browse.
- Comments and tickets created for a user are posted as that user, not as the app.

## How we built it
- **Forge modules:** `jira:workflowValidator`, `jira:issuePanel`, `jira:projectPage`, `jira:adminPage`, `trigger`, `rovo:agent` (prompt, skill, and icon as resources), `rovo:mcp`, `rovo:skill`, `graph:connector`, 10 `action`s. UI Kit for all screens, with the Forge bridge `rovo.open` API to launch the agent in context.
- **Pure rules engine:** `src/core` has no Forge imports. The validator, panel, Fleet Command, and AI tools all call the same functions, so they always agree.
- **Race-safe storage:** one key per record, read with prefix queries. Serial locks and hash-chain slots use KVS `FAIL_IF_EXISTS`, so two simultaneous closes of the same part can't both succeed.
- **Teamwork Graph:** six documented curated queries (`atlassianTeamsBySpace`, `atlassianTeamMembers`, `jiraWorkItemGoals`, `jiraSpaceWorkItems`, and the user's reported and assigned work items), all run as the user with granular `read:graph:*` scopes.
- **123 automated tests in 14 files**, including concurrent-close races, permission denials, approval tampering, Ed25519 signing, photo-draft isolation, Teamwork Graph reads and connector writes, proof forgery detection through the offline CLI, and an end-to-end run of the demo scenario.
- Runs on Atlassian: no external egress.

## Challenges
- **Making "AI can't approve" true.** Our first version kept the approval when Rovo restaged a claim, so the AI could change what a human had approved. Binding the approval to a content digest fixed this at the root.
- **Concurrency without transactions across keys.** We replaced shared index arrays with per-record keys and used `FAIL_IF_EXISTS` as a lock, then wrote tests that fire concurrent closes to prove it.
- **Demoing four-eyes with one judge.** The demo seeds a synthetic technician so a single person can play the second approver, plus a ticket where they are the installer, so they can watch self-approval get refused.

## Accomplishments
- A validator that fails closed on every error path.
- Tamper evidence a judge can check: break the chain in the drill, then verify an exported pack offline.
- One rules engine behind 4 UIs, 10 AI tools, and a Teamwork Graph connector.

## What we learned
Deterministic code should make the decision, and AI should handle the messy input and the explanation. Splitting the work that way made the AI features more useful because we could let them do more without risk.

## What's next
- Read approved suppliers and recalls from external registries via Forge Remote.
- Bulk claim import from purchase orders.
- Per-project policy profiles.

## Built with
Atlassian Forge, Jira Cloud, Rovo Agents, Rovo MCP, Rovo Skills, Teamwork Graph, Forge UI Kit, Forge KVS, TypeScript, Vitest.

## Judge quick-start (about 5 minutes)
1. Install PartGate Judge Preview from the installation link (https://developer.atlassian.com/console/install/2c4b0b42-e213-471c-8645-7437379859d9?signature=AYABeGy4h%2FVIqSnJ6asO9HQ58uAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2gMwofTb67fVo5g7evmqPAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJvbZnAZEWqvEm8MowIBEIA7%2Fuaf1MYz1Dr%2Fa41JMtHnV9wbeBv9dZPdWpfT0rA3WWIHk1Xq%2FjJiF4vNIUFH3nKGQ8eDm813J5pEdkgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFIPrL4pW95uEFODlY5IBNVAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMfLdrXrY562spfk21AgEQgDsnwujulaWqOpFO8fPqep7tQaCpmK16jUxo9GbR9kBoYI8DTIjosBOH5yJB0zeUfftBVus8w3hapQQbaAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbv6j8gZF%2F8QVu6K%2BoDRU7MAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyESHmcjdzXOkd2f4ICARCAOwkPdnBpPdcljUNrmww0FhewzdVnJ8D1e4D6KfQn5frqb3%2B0QESU9L%2BHBBr1uWFi6WwuESvD5IuX80yDAgAAAAAMAAAQAAAAAAAAAAAAAAAAAC3ZxQKXTsOLBr%2BQwbYi8YT%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJvGRulOhyPRDQSBDaS57LQbCgrxolR6sx5WJS88hxsRR9wzxMcItH96TnYjP9sSXW6U3GzE5afUylKpse00NZPf2c%3D&product=jira) and approve the scopes. The main app is on Marketplace, pending approval: https://marketplace.atlassian.com/apps/1845498095. Open any PartGate page once and click **Allow access**.
2. Create a company-managed project (for example key `REP`).
3. **Jira settings > Apps > PartGate Admin & Demo**: enter the project key and click **Load demo scenario**. This creates 5 real repair tickets.
4. **Attach the validator to the Done transition**, or nothing is blocked:
   - **Project settings > Workflows** (or **Jira settings > Work items > Workflows**), then edit the project's workflow.
   - Select the transition into **Done**, open **Rules** (or **Validators** in the older editor), and click **Add validator** (or **Add rule**).
   - Choose **PartGate Repair Close Validator**, save, and **Publish** the workflow.
5. Move the demo's reused-serial ticket to **Done**. Jira refuses with `DUPLICATE_SERIAL`. The full walkthrough is in the README.

---

## Demo video script (target 3:00)

| Time | Screen | Narration |
| :--- | :--- | :--- |
| 0:00 | Title card, then a Jira repair board | "When a counterfeit part gets installed on an aircraft, the paperwork usually says everything was fine. PartGate makes Jira refuse to close the ticket instead." |
| 0:15 | Admin page: **Load demo scenario** | "One click creates five real repair tickets, each with a different problem." |
| 0:25 | Ticket 2: drag to Done, validator error | "This serial is already installed on another aircraft. Jira won't let it close, and it tells you exactly why: DUPLICATE_SERIAL." |
| 0:40 | Ticket 3 + Rovo chat: "Is this ready to close?" | "The Rovo agent explains the blockers: a flagged grey-market supplier and an expired lot. It cites the exact codes, and it can draft an escalation." |
| 1:00 | Ticket 5: click Sign off, refusal | "I'm the installer of record on this one, so I can't approve my own work. That's the four-eyes rule." |
| 1:10 | Ticket 4: "Who could sign off", then Sign off, then Done, witness comment | "Teamwork Graph suggests inspectors from the team that owns this project. Here I'm the inspector: I sign off, close it, and PartGate mints a receipt and anchors it on the ticket." |
| 1:30 | Ticket 4: ask Rovo to restage with a different serial | "Watch what happens if the AI changes a detail after I approved it. The approval is gone. The AI can investigate, but it can never approve." |
| 1:50 | Fleet Command: quarantine BATCH-2026-Q4, goals at risk | "Recall day. Quarantine one batch and see the blast radius: one part already in service, open repairs blocked before install, and the company goals now at risk." |
| 2:10 | Create linked recall tickets | "PartGate creates linked recall tickets, posted as me, so the action is attributable." |
| 2:20 | Tamper drill, then terminal running verify-pack | "Every receipt is hash-chained. Change one byte and the chain breaks at that exact record. Auditors can verify the export offline." |
| 2:40 | Claude Desktop or another MCP client calling get-repair-context | "The same ten tools work in any MCP client, with the user's own Jira permissions. Here it pulls goals at risk and candidate inspectors from Teamwork Graph." |
| 2:50 | Architecture slide | "One deterministic rules engine, four UIs, ten AI tools, a two-way Teamwork Graph integration, zero external egress. PartGate." |

## Submission checklist
- [ ] `forge deploy -e production` and generate the installation link (**Developer console > Distribution**).
- [ ] Install from that link on a second, clean site and run the README walkthrough end to end.
- [ ] Confirm Rovo is enabled on the test site, and test the agent, the **Ask PartGate Investigator** button, and an MCP client.
- [ ] Link an Atlassian team to the demo project and a goal to a demo ticket, so the Teamwork Graph sections show data on camera.
- [ ] Try the automation rule in the README. Leave it out of the video if it fails.
- [ ] Connect the PartGate connector in Atlassian Administration, opt the demo project in, click **Sync now**, then search Rovo for a demo serial. Allow 10 to 15 minutes for indexing (about 13 minutes on the demo site).
- [x] Marketplace listing submitted, pending approval: https://marketplace.atlassian.com/apps/1845498095.
- [ ] Record and upload the video (public YouTube or Vimeo).
- [ ] Paste the installation link and the README setup steps into Devpost, including the step that attaches **PartGate Repair Close Validator** to the Done transition.
- [ ] Make the repository accessible to judges if required.
- [ ] Submit before **December 22, 2026, 12:00 PM PT**.
