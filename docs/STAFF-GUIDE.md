# Scorecard staff guide

Open `/scorecard/staff` and sign in with your staff identity. Start a draft from the current publication, or open the draft you are working on.

## Add an official roll call

1. In **Votes to score**, open **Add a roll call from an official source**. Paste a House Clerk vote page or XML link, or a Senate roll-call page or XML link.
2. Choose **Read roll call** and check the bill, question, date, chamber, and ballot count. If any legislators are missing, add them to the draft roster and read the roll call again. Senate votes require a reviewed LIS-to-Bioguide crosswalk.
3. Enter the short title, president and party, reform position, weight, topic, and rationale. Choose **Add reviewed roll call to draft**. The draft stores the ballots and the source capture with its digest.
4. Check the evidence cutoff, then save the draft. Open **Review & publish** and inspect any grade changes. Ask another authorized staff member to review it. An authorized publisher can publish after approval.

## Add bill support

Open **Add bill support from Congress.gov** under **Votes to score**, and enter the Congress and bill number, such as **119** and **H.R. 2**. Set the draft’s evidence cutoff first. Read the bill, check the supporter count and sign-on dates, and enter the editorial details. Choose **Yes** if sponsorship supports reform, or **No** if it counts against reform. The sponsor and current cosponsors who signed on by the cutoff date receive records. Later sign-ons are left out, and the import shows how many. Withdrawn cosponsors are excluded. With a past cutoff, support withdrawn since then cannot be reconstructed. If the cutoff changes before you add the item, read the bill again. If it changes after you add the item, the scorecard does not detect it: retire the item and import it again. Save and submit the draft through the same review process.

## Adjust or retire an item

Select an item under **Votes to score**. When you change its weight or reform position, open **Per-legislator impact** to compare grades and alignment within the draft. To retire an item, choose **Preview retirement** and inspect the proposed impact. Confirm to remove the item and its records from the draft. Save and submit the draft through **Review & publish**.

## Review a scheduled roster change

Under **Legislators**, open **Scheduled roster update** and choose **Preview latest roster capture**. Review additions and updates. Legislators absent from the capture stay on the draft roster until staff decide their status. Choose **Apply roster changes to draft**, save, and submit it for review. Applying a roster capture preserves the draft’s evidence cutoff.

## Group repeated votes

In **Votes to score**, open **Repeated-vote series**. Name the reform question, choose a chamber, select at least two roll calls, and explain why the questions are comparable. Save the series in the draft and send it through **Review & publish**. Start with the Section 702 reauthorization and its reform amendments once staff have reviewed which roll calls test the same question.

## Add an official contact link

Under **Legislators**, choose a member and enter the office’s official HTTPS contact page on house.gov or senate.gov. The link appears in the share panel after the draft is reviewed and published. Clear the field if the scorecard should omit the link.

## Environment setup

The intake endpoint requires real staff authentication. Configure Cloudflare Access for `/scorecard/editor*`, `/scorecard/staff*` and `/scorecard/api/staff/*`, and set `STAFF_ROLES`, before enabling the staff workflow. Never set `STAFF_OPEN_STAGING` in production.

Set `SENATE_LIS_CROSSWALK` for the Worker environment that will import Senate votes. Its value is a reviewed JSON object that maps Senate LIS IDs to Bioguide IDs. House intake can run without this setting.

Set `CONGRESS_API_KEY` as a Worker secret in each environment that imports bill support. The browser and stored source URLs do not receive the key.

### Scheduled roster storage

The workflow's `store` job sends the newest complete capture and its original response pages to D1. GitHub also keeps the capture as an artifact for 14 days. The token can send captures only; staff Access controls who can read and apply them. A capture sent with a stolen token could look like an official one, so keep the token out of every other job.

The `store` job runs only on `main`, and is skipped until the repository variable `SCORECARD_ROSTER_URL` is set. Apply migration `0003_staged_roster.sql` to the target database. Then follow these steps in order:

1. **Check for other copies.** Look for `ROSTER_INGESTION_TOKEN` in the organization's and the repository's Actions secrets. Delete any repository copy, and remove this repository's access to any organization copy. If you find either, treat the token as exposed: create a new one in step 4 and never reuse the old one. If a Worker already uses the old token, replace it there right away. Also check that the organization does not define a `SCORECARD_ROSTER_URL` variable that this repository can use, because it would turn the job on early. On November 30, 2026, the repository's only secret was `CONGRESS_API_KEY`, and it had no variables or environments. Organization settings were not checked.
2. **Create the environment.** In the repository settings, create an environment named exactly `roster-ingestion`. Do this before step 5: when a job names an environment that does not exist, GitHub creates it without any protection.
3. **Limit it to `main`.** Under **Deployment branches and tags**, choose **Selected branches and tags** and add only the branch `main`. Add no tag rules. Clear **Allow administrators to bypass configured protection rules**. Required reviewers are optional. Each upload would then wait for approval, which could also hold up later roster captures. By default, GitHub keeps only one waiting run in this workflow’s group and cancels older ones.
4. **Add a new token.** Generate a random token. Save it as the secret `ROSTER_INGESTION_TOKEN` in the `roster-ingestion` environment only, never as a repository or organization secret. Save the same value on the matching Worker. `--env` must match the site in step 5:

   ```sh
   npx wrangler secret put ROSTER_INGESTION_TOKEN --env staging
   ```

5. **Set the repository variable last.** Set `SCORECARD_ROSTER_URL` as a repository variable. An environment variable cannot turn the job on, because GitHub decides whether to run the job before it loads the environment. It could still change the address the job uses, so do not set one. Use one of these addresses:
   - `https://restore-the-fourth-scorecard-staging.zaki-0c1.workers.dev/scorecard/api/ingestion/roster`
   - `https://restorethe4th.com/scorecard/api/ingestion/roster`

   Do not use the production address until the production Worker serves that route. After the next run on `main`, check its summary.

To stop storage, delete the `SCORECARD_ROSTER_URL` variable. If it is set but the token is missing, the `store` job fails and sends nothing. `scripts/ingestion/store-roster.mjs` refuses any site that is not on its list, so adding a site takes a code change on `main`. Administrators can bypass review for that change.

These protections have limits:

- The code cannot check or enforce any of the settings above. It cannot tell whether the environment is protected, whether another copy of the token exists, or whether the GitHub and Worker tokens match.
- A manual run uses the workflow file from the branch it runs on. A changed workflow on another branch can drop the `main` check, the switch and the list of sites. It still cannot read the token if the environment allows only `main` and no other copy of the token exists. Naming an environment that does not exist yet would create it without protection.
- Branch and environment rules do not protect against anyone who can push to `main` or administer the repository. They can change the workflow, the list of sites or the rules. On November 30, 2026, `main` required one approving review but let administrators bypass it.
- The rules also do not protect against compromised GitHub Actions, or anyone who can manage the Worker's secrets. The workflow pins its actions to major versions, not to exact commits.
- The Worker can check that a capture is consistent, but not that it came from Congress.gov. Staff still need to review every roster change.
