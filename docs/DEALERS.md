# For dealerships

Car-tographer is a free, open-source tool that a **shopper runs on their own computer** to compare advertised car offers. Here is what it does on your website, and how to opt out in one step.

## What Car-tographer does on your site
- It reads public pages (your home page and your specials or offers pages) for **one shopper at a time**, at human speed: at least 5 seconds between pages and at most 40 pages per visit.
- It **honors robots.txt**. A `Disallow` for its own name `car-tographer`, for `*`, or for AI agents such as `Claude-User`, stops it. It identifies itself honestly: `Car-tographer/0.1 (personal car-shopping assistant; read-only; respects robots.txt)`.
- It **stops at the first block**: a 401, 403 or 429 response, a CAPTCHA, a bot challenge or a login page. It never retries and never works around a block.
- It never fills in or submits forms, never logs in, never clicks "get e-price" or "chat", and never contacts your staff.
- It **republishes nothing**. The offers it reads stay on the shopper's computer. The project runs no server and keeps no database of your prices.

**Third-party widgets.** Some dealer sites show offers inside a third-party widget. Car-tographer reads that widget's text only if the widget's own robots.txt allows it. Otherwise it skips the widget, emptying it before anything on the page is read or photographed, and tells you to check that dealer by hand.

## No dealer listing
This release publishes **no dealer directory**: the project lists no dealerships, so there is no listing to remove. A shopper's copy of Car-tographer reads only the dealer websites that shopper pastes in. The demo's dealers and offers are all fictional.

## Opting out: never visit my site
**Never visit my site** (`never_visit`): your domain goes on a list that every copy of Car-tographer enforces. The engine refuses to open any page on your domain, exactly like its built-in "never visit" list, even when a shopper pastes your address. No setting lets a user override it.

### How to ask
- **Open a GitHub issue** with the form [**Dealer: never visit my site**](https://github.com/REPO_OWNER/car-tographer/issues/new?template=dealer-removal.yml). This is the way to ask. You only need your website domain. The issue is public, so don't put names, phone numbers or email addresses in it.
- **Robots.txt already works**, with no request needed, and stops Car-tographer on your site immediately. To block only Car-tographer and leave search engines alone, add:
  ```
  User-agent: car-tographer
  Disallow: /
  ```
  The engine honors this group. `User-agent: *` (or `User-agent: Claude-User`) with `Disallow: /` also stops it.

**What we ask for:** this hides your site from every Car-tographer user, so the request must show it comes from the dealership. Do one of these:
- **Site token:** when you open the issue, we reply with a short token. Put it in a plain-text file at `https://<your domain>/car-tographer-optout.txt`, then say so in the issue.
- **Email from your domain:** once a removal email address is listed on this page, send the request from an address at your dealership's own domain.

A `car-tographer` robots.txt block (above) works at once and needs no request at all.

### What happens next
- Requests are reviewed by hand. We aim to act **within about 7 days** and ship the change in the next release.
- We record **only the domain, the level, the date and how the request was verified** (`site_token` or `domain_email`) in `directory/optout.json`. We never store who asked, your name or your email in the public repository.
- Only the dealership itself can reverse an opt-out. Third-party pull requests can't.

## Help shoppers read your offers correctly
If you publish your offers as structured data (`schema.org/Offer` in JSON-LD) with the payment, term, amount due at signing and expiry, tools like Car-tographer can read them exactly, without guessing from page text.
