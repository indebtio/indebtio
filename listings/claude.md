# Claude directory

## Listing

- **Name:** Indebtio
- **One line:** Keep track of money between you and people you know: record debts, split bills and get reminders you send yourself.
- **Server URL:** https://indebt.io/mcp
- **URL slug (permanent):** indebtio
- **Categories:** Finance, Productivity
- **Website:** https://indebtio.com/
- **Documentation:** https://indebtio.com/guide/
- **Privacy policy:** https://indebtio.com/privacy/
- **Terms:** https://indebtio.com/terms/
- **Support:** support@indebt.io
- **Icon:** `chatgpt/assets/logo.png`

### Description

Indebtio keeps track of money between you and people you know. Say what happened, such as "Tom borrowed €200 for the concert tickets", and it's recorded, in any currency and in both directions.

What you can do:
• See who owes you, whom you owe, and how things stand with one person
• Split a bill into one debt per person
• Record payments, also one payment that covers several debts
• Schedule a reminder with a message you approve, once, repeating or following a payment plan
• Share a private page where the other person can confirm the debt, say they've paid, suggest a plan or say something's wrong, without an account
• Hear what's new: answers, payments to confirm and reminders that are due

Reminders go to you, and you send the message yourself. Indebtio never contacts the other person, doesn't move money, isn't a debt collector and gives no legal advice.

It's for private individuals, not for businesses that collect debts. It stores only the name you give the other person, never a phone number or email. You can download or delete everything on your account page. Indebtio is open source, and its pages are in English.

## Example prompts

1. Tom borrowed €200 for concert tickets. He'll pay me back by the end of next month.
2. I paid €120 for dinner with Noah and Olivia. Split it equally between the three of us.
3. How do things stand between me and Tom?
4. What's new, and which payments should I confirm?
5. Remind me in a week to ask Sarah for the deposit. Write her a friendly message that I can send.

## Technical answers

- **Sign-in:** OAuth 2.1 with PKCE. Clients register themselves, or use a client ID metadata document.
- **Reads and writes:** both. The user chooses on the consent page whether the assistant may only
  read. Every tool has a title and says whether it reads, adds or changes.
- **API:** Indebtio's own. It calls no other company's API for the user.
- **Money:** Indebtio records what people say they paid. It can't move, hold or send money, and no
  tool can see or change the payment details a user shows on their debt pages.
- **Health data:** none. **Ads or sponsored content:** none. **AI-made media:** none.
- **Text from other people:** the other person can write on the debt page. Results mark that text
  as theirs, and nothing they write counts as the user's approval.
- **Data:** in the EU, on Cloudflare. Only a display name is stored about the other person.
- **Interface:** one card (MCP Apps), used by `get_briefing`, `get_person`, `create_debt` and
  `split_bill`.

## Pictures

| File | Prompt |
| --- | --- |
| `screenshots/briefing.png` | What's new? |
| `screenshots/split.png` | I paid €120 for dinner with Noah and Olivia. Split it equally between the three of us. |
| `screenshots/person.png` | How do things stand between me and Tom? |
| `screenshots/debt.png` | Daniel borrowed €80 from me today for a train ticket. He'll pay me back in four weeks. |
