# Launching the Solon Watch web app

The app lives in the `app/` folder. It reads the same daily data files as the landing page, so once this branch is merged it updates itself every morning. These steps take about an hour, all on free plans. Do them in order.

Nothing here changes the landing page. Visitors keep seeing it until step 6.

## 1. Merge the app into the main branch (2 minutes)

1. On GitHub, open the repository and click **Pull requests**, then the pull request named **Web app**.
2. Click **Merge pull request**, then **Confirm merge**.
3. Wait about two minutes, then open `https://hqsolonwatch.github.io/solon-data/app/`. The site works now, without accounts. Try a ZIP code and the map.

## 1b. Build the street-level map lines (2 minutes, then it runs on its own)

The map shows district lines over real streets. The full-detail lines come from the Census Bureau and are built by the **District maps update**. Run it once now instead of waiting for the 3rd of the month:

1. Click the **Actions** tab, then **District maps update** on the left, then **Run workflow**, then the green **Run workflow** button.
2. It takes several minutes. Until it finishes, the map shows slightly simpler lines.

## 2. Turn on accounts with Supabase (20 minutes)

1. Go to https://supabase.com, sign up, and click **New project**. Name it `solon-watch`. Pick a United States region. Save the database password somewhere safe (you won't need it day to day).
2. When the project is ready, click **SQL Editor**, then **New query**. Open `supabase/schema.sql` in this repository, copy everything, paste it in, and click **Run**. It should say "Success."
3. Click **Authentication**, then **URL Configuration**.
   - **Site URL:** `https://hqsolonwatch.github.io/solon-data/app/`
   - Under **Redirect URLs**, add the same address.
   - Click **Save**.
4. Click **Project Settings** (the gear), then **API Keys**. You need two values plus the project address (shown under **Data API** or at the top of the project page, like `https://abcdefghijkl.supabase.co`):
   - the **publishable** key (starts with `sb_publishable_`). If you only see "anon" and "service_role", use **anon** here.
   - the **secret** key (starts with `sb_secret_`), or **service_role** on the older screen. Treat this one like a password.
5. Put the public values in the app: on GitHub, open `app/config.js`, click the pencil, paste the project address between the quotes after `SUPABASE_URL:` and the publishable key after `SUPABASE_ANON_KEY:`. Click **Commit changes**.
6. Put the secret values in GitHub, never in a file: **Settings → Secrets and variables → Actions → New repository secret**.
   - `SUPABASE_URL`: the project address
   - `SUPABASE_SERVICE_ROLE_KEY`: the secret key
   - `SITE_URL`: `https://hqsolonwatch.github.io/solon-data/app/`

Test it: open the app, click **Sign in**, enter your email, and click the link in the email. Then follow a bill.

Supabase's built-in email sender is meant for testing and sends only a few sign-in emails an hour. That's fine for the first testers. Step 4 removes the limit.

## 2b. Address suggestions while typing (5 minutes, free)

1. Sign up at https://www.geoapify.com (no credit card) and create a project. Copy its API key.
2. In the key's settings, limit it to your site's address (`hqsolonwatch.github.io`, and later `solonwatch.com`) so others can't use it.
3. On GitHub, open `app/config.js`, click the pencil, paste the key after `GEOAPIFY_KEY:`, and commit.

The free plan covers 3,000 lookups a day, enough for several hundred people entering an address. Without a key, the address box still works; it just doesn't suggest.

## 3. Check on a phone (10 minutes)

On your phone, open the app and try: enter a ZIP code, drop a pin on the map, sign in, follow a bill, and use **Message before the vote** (it copies your message and opens the official's contact form).

## 4. Turn on the daily digest with Resend (after the domain works)

This needs control of solonwatch.com's DNS settings (the Zoho request). Until then, the digest step skips itself and nothing breaks.

1. Sign up at https://resend.com. Click **Domains → Add domain**, enter `solonwatch.com`. Resend shows a few DNS records. Add each one in the domain's DNS settings, exactly as shown, and wait for Resend to say **Verified**.
2. Click **API Keys → Create API key**. Copy it.
3. Add two more GitHub secrets:
   - `RESEND_API_KEY`: the key
   - `DIGEST_FROM`: `Solon Watch <digest@solonwatch.com>`
4. Make sign-in emails unlimited too: in Supabase, **Authentication → Emails → SMTP Settings**, turn on custom SMTP and enter host `smtp.resend.com`, port `465`, username `resend`, password = the Resend API key, sender `digest@solonwatch.com`, sender name `Solon Watch`.

The first digest run saves a starting point and sends nothing. From the next morning on, people get one email on days when a bill they follow moves. The free plan sends 100 emails a day; the digest stops at 95 and logs how many people it skipped.

## 4b. Simple explanations for every bill (optional, pennies a month)

The bills on the site at launch already have simple explanations. New bills get one automatically if you add an Anthropic API key; without it, new bills show the first sentence of the official summary until one is written. Every bill also links to its full official explanation either way.

1. Sign up at https://console.anthropic.com, add a payment method and buy the smallest amount of credit offered.
2. Click **API Keys → Create Key**. Copy it.
3. Add a GitHub secret named `ANTHROPIC_API_KEY` with the key.

The pipeline uses Claude Haiku 5.5 and only sends bills whose official summary is new or changed. At the published price ($0.10 per million tokens in and $0.50 per million out; a token is about three-quarters of a word), explaining all 500-plus bills tracked so far costs well under a dollar, and a normal day costs a fraction of a cent. To write or correct one by hand, add it to `overrides/summaries.yaml`; hand-written ones always win.

## 5. Point solonwatch.com at the site (after the domain works)

1. In the domain's DNS settings, add the records GitHub lists at https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site (four `A` records for `solonwatch.com`, and a `CNAME` for `www` pointing to `hqsolonwatch.github.io`).
2. On GitHub: **Settings → Pages → Custom domain**, enter `solonwatch.com`, **Save**, and once it checks out, tick **Enforce HTTPS**.
3. Update the addresses from step 2 (Supabase Site URL and Redirect URLs, and the `SITE_URL` secret) to `https://solonwatch.com/app/`.

## 6. Launch: send visitors to the app

On GitHub, open the `index.html` file at the top of the repository, click the pencil, change `url=site/` to `url=app/` and `href="site/"` to `href="app/"`, and commit. The landing page stays available at `/site/`.

## January 3, 2027: the new Congress

In `config.yaml`, set `congress: 120`, `house_years: [2027, 2028]`. Keep `election_cycle: 2026` until spring so the Money section shows the election members just won (switch to 2028 once first-quarter reports are in). Then run **Daily data update** and **District maps update** from the **Actions** tab. The map and ZIP lookup rebuild from the new districts. If the district run fails because the Census file for the new Congress isn't out yet, send the error to Claude.

## If something goes wrong

- **The app says something didn't load:** check the **Actions** tab for a red X, and open `data/status_daily.json`.
- **Sign-in link doesn't arrive:** check spam, and wait a few minutes; the built-in sender is slow and limited until step 4.
- **Sign-in link opens but you're not signed in:** the Site URL and Redirect URLs in step 2.3 must match the address exactly, including the ending `/`.
- **No digest emails:** open the latest **Daily data update** run and expand **Send daily digest**. It says what's missing.
