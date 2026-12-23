# For dealerships

Car-tographer is a free, open-source tool that a **shopper runs on their own computer** to compare advertised car offers. Here is what it does on your website, and how to opt out in one step.

## What Car-tographer does on your site
- It reads public pages (your home page and your specials or offers pages) for **one shopper at a time**, at human speed: at least 5 seconds between pages and at most 40 pages per visit.
- It **honors robots.txt**. A `Disallow` for its own name `car-tographer`, for `*`, or for AI agents such as `Claude-User`, stops it. It identifies itself honestly: `Car-tographer/0.1 (personal car-shopping assistant; read-only; respects robots.txt)`.
- It **stops at the first block**: a 401, 403 or 429 response, a CAPTCHA, a bot challenge or a login page. It never retries and never works around a block.
- It never fills in or submits forms, never logs in, never clicks "get e-price" or "chat", and never contacts your staff.
- It **republishes nothing**. The offers it reads stay on the shopper's computer. The project runs no server and keeps no database of your prices.

**Third-party widgets.** Some dealer sites show offers inside a third-party widget. Car-tographer reads that widget's text only if the widget's own robots.txt allows it. Otherwise it skips the widget, emptying it before anything on the page is read or photographed, and tells you to check that dealer by hand.

## Our public dealer directory
To help shoppers find nearby dealers without hammering manufacturer sites, the project publishes a small directory of **business facts only**: licensed motor-vehicle dealers and car dealerships from public open data (current state license lists, Wikidata and OpenStreetMap; see `directory/SOURCES.md`). Each listing has the dealership name, business address, website and makes. `makes` is a make named in the business name or source tag; it is not a statement of franchise status. The directory contains no prices, ratings, opinions, photos, logos or information about people. Names are used only to identify each business. There is no affiliation or endorsement. Websites come mostly from OpenStreetMap and may be out of date: tell us if yours is wrong.

## Two ways to opt out
| Level | What happens |
|---|---|
| **1. Remove my listing** (`remove_listing`) | Your dealership is removed from the public directory. Shoppers can still choose to point their own copy of Car-tographer at your site. |
| **2. Never visit my site** (`never_visit`) | Your listing is removed **and** your domain goes on a list that every copy of Car-tographer enforces. The engine refuses to open any page on your domain, exactly like its built-in "never visit" list. No setting lets a user override it. |

Either level also works as a correction channel: "our specials page moved" or "this is not our website".

### How to ask
- **Open a GitHub issue** with the form [**Dealer: remove my listing / never visit my site**](https://github.com/REPO_OWNER/car-tographer/issues/new?template=dealer-removal.yml). This is the way to ask. You only need your website domain. The issue is public, so don't put names, phone numbers or email addresses in it.
- **Robots.txt already works**, with no request needed, and stops Car-tographer on your site immediately. To block only Car-tographer and leave search engines alone, add:
  ```
  User-agent: car-tographer
  Disallow: /
  ```
  The engine honors this group. `User-agent: *` (or `User-agent: Claude-User`) with `Disallow: /` also stops it.

**What we ask for:**
- **Remove my listing:** no proof needed. Opting out of a listing is low-stakes, so we err toward honoring it.
- **Never visit my site:** this hides your site from every Car-tographer user, so the request must show it comes from the dealership. Do one of these:
  - **Site token:** when you open the issue, we reply with a short token. Put it in a plain-text file at `https://<your domain>/car-tographer-optout.txt`, then say so in the issue.
  - **Email from your domain:** once a removal email address is listed on this page, send the request from an address at your dealership's own domain.

  A `car-tographer` robots.txt block (above) works at once and needs no request at all.

### What happens next
- Requests are reviewed by hand. We aim to act **within about 7 days** and ship the change in the next release.
- We record **only the domain, the level, the date and how a never-visit request was verified** (`site_token` or `domain_email`) in `directory/optout.json`. We never store who asked, your name or your email in the public repository.
- The project's automated checks fail if an opted-out domain ever appears in the directory.
- Only the dealership itself can reverse an opt-out. Third-party pull requests can't.

## Help shoppers read your offers correctly
If you publish your offers as structured data (`schema.org/Offer` in JSON-LD) with the payment, term, amount due at signing and expiry, tools like Car-tographer can read them exactly, without guessing from page text.
