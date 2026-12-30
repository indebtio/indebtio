# Directory listings

Everything needed to submit Indebtio to the app directories of ChatGPT and Claude.

| File | For |
| --- | --- |
| `chatgpt/` | The package for ChatGPT: listing text, server settings, test cases and icons |
| `claude.md` | The answers for Claude's submission form |
| `screenshots/` | The card inside a chat, from the sample data |
| `sample-data.mjs` | Fills the reviewers' test account |

When a tool or its behaviour changes, check the test cases and texts here too.

## The test account

Reviewers can't use a passkey, so they sign in with recovery codes.

1. In a private window, make an account on https://indebt.io named **Alex Sample**. Save the
   10 recovery codes. Each works once.
2. On the account page, make an API key that can make changes.
3. Run `INDEBTIO_API_KEY=... node listings/sample-data.mjs`. It deletes the account's debts and
   adds the sample ones. Run it again just before each submission: the dates count from that day.
4. Remove the API key.

Sign-in steps for the reviewer: *Open the sign-in page, choose "Lost your passkey?" and enter one
of these codes. Each code works once.* Give each directory its own half of the codes, and never
put them in this repository.

## ChatGPT

1. Verify your identity in the organization settings on platform.openai.com.
2. Record a short video that shows the five test cases, and have a link to it that reviewers can open.
3. Make the ZIP: `cd listings/chatgpt && zip -r ../indebtio.zip .`
4. Upload it on platform.openai.com/plugins.
5. For the domain check, save the token from the portal as
   `apps/worker/public/.well-known/openai-apps-challenge` and deploy.
6. Connect the server with the test account, and run each test case once.
7. Enter the video link and the test account's sign-in steps under *Review details*, then submit.

## Claude

1. Add `https://indebt.io/mcp` as a custom connector with the test account, and run every tool once.
2. Open claude.ai/directory/manage, choose *Submit new* and then *MCP connector*.
3. Fill in the form from `claude.md` and add the pictures from `screenshots/`.
4. Reviewers ask for the test account by email. Don't put the codes in the form.
