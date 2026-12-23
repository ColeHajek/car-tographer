# Responsible use

Car-tographer reads public car-dealer web pages the way a careful shopper would: slowly, read-only, and only on pages anyone can open. The rules below are **enforced in code** unless they're marked *(your responsibility)*.

## Read only
- It never submits forms, never logs in, never creates accounts, and never starts chats, reservations or credit applications.
- Pages are read in a fresh, signed-out browser profile. Your own browser sessions and saved passwords are never involved.
- It never visits a link found inside a quote or listing you paste in. It only reads what you give it.

## It stops when a site says no
- It obeys `robots.txt`, using whichever rule is stricter: the general one or a rule aimed at AI agents.
- A blocked `robots.txt`, a CAPTCHA or bot check, an HTTP 401/403/429, a login wall, or a redirect to a denied site stops that site for the whole run. There are no retries and no workarounds: no CAPTCHA solving, proxy rotation or stealth.
- Some dealer sites show offers inside a third-party widget. Car-tographer reads that widget's text only if the widget's own `robots.txt` allows it. Otherwise it skips the widget, emptying it before anything on the page is read or photographed, and tells you to check that dealer by hand.
- A built-in list of sites is never visited at all, including marketplaces and listing sites whose terms forbid automated access. It can't be turned off. Your own `engine/config/blocklist.txt` can only add sites to it.
- Dealerships that ask not to be visited are added to [`directory/optout.json`](../directory/optout.json), and the engine skips them. See [DEALERS.md](DEALERS.md).
- *(your responsibility)* If a site or dealer asks you to stop, stop.

## It's gentle
- At most one page load every 5 seconds per site, and at most one agent per site.
- At most about 40 pages per site per run.
- By default 4 agents run in parallel. Going above 4 needs explicit confirmation, and the limit is 8.
- *(your responsibility)* Search when you're actually shopping. Don't use it to monitor dealers on a schedule.

## It's honest
- When it fetches robots.txt it sends a descriptive user agent that names the project.
- Every offer keeps its source link and the time it was read, so you can check any number by hand.

## It's personal and private
- Results stay on your computer, in the git-ignored `runs/` folder.
- It records offer facts only: the vehicle, the price, the terms and the fine print. It never records people's names or contact details.
- *(your responsibility)* It's for your own shopping research. Don't republish or sell what it collects, and don't post rankings that name real dealers.

## Your AI account
- Car-tographer calls your own, unmodified, locally installed AI tool. With Claude, that's Claude Code, which you sign into yourself (or your own API key). Car-tographer never shows a sign-in screen and never reads, stores or sends your credentials.
- *(your responsibility)* Your usage counts against your own plan, under your provider's terms. For Anthropic, those are the [Consumer Terms](https://www.anthropic.com/legal/consumer-terms), the [Usage Policy](https://www.anthropic.com/legal/aup) and [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance). Don't run it on your subscription for other people.
