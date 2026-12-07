# Avenues Robotics Store

A small store page for team shirts and hoodies. Families add items and sizes to a cart, then check out with their contact info. **No payment is collected online.** Each order goes into a Google Sheet so you can bill families later.

```
index.html          the store page (cart, checkout, everything)
store.json          products, prices, sizes, teams, deadline  ← edit this one
img/                web-sized product photos + logo
hat_survey/         hat vote form (see hat_survey/README.md)
apps-script/Code.gs backend for orders AND hat votes, pasted into one Google Sheet
product_img/        your original artwork (not published; see .gitignore)
```

---

## 1. Edit `store.json`

- **price**: the price for each product. **upcharge** adds extra for certain sizes, for example `{ "Adult 2XL": 2, "Adult 3XL": 4 }`.
- **sections**: the headings on the page, in order. Each product's **section** (`ar`, `team` or `hats`) decides which heading it appears under. The section with `"teamFilter": true` gets the team filter buttons. A section with a `link` shows a short message and a button instead of products.
- **filterLabel** (optional): the product's name on the filter buttons above the grid. Without it, the button shows the team name.
- **sizeSets**: the sizes offered for shirts (`tee`), the hoodie (`hoodie`), hats (`hat`, just "One size") and the team-color hat (`teamHat`, one entry per team). A product whose size set has only one entry shows it already selected.
- Optional product fields, used by the hats: **back** can be left out for a product with one photo (no Front/Back switch). **detail** replaces the line under the name (for example the hat color). **sizeLabel** renames the dropdown, for example `"team"` gives "Select team". **wide: true** makes the card span the whole row, for the team lineup image.
- **orderDeadline**: for example `"2026-12-12T23:59:00-05:00"`. Leave it `""` for no deadline. Once the deadline passes, the page closes ordering automatically.
- **preview**: while it's `true`, a "PREVIEW: Ordering will start soon" banner shows at the top of the page, and the cart and Add to cart buttons are turned off. People can still open the size and team dropdowns to see what's offered. Set it to `false` to open ordering.
- **pricesTBD**: while it's `true`, every price on the page shows "TBD". The real prices stay in `price` and `upcharge`, and the order script still uses them. Set it to `false` to show prices.
- **storeOpen**: set it to `false` to close ordering right away.
- **contactEmail**: shown on the page so families can ask questions.
- **orderEndpoint**: paste your Apps Script URL here (step 3). Until you do, the checkout shows "Ordering isn't set up yet" and no orders go through.

## 2. Put the site on GitHub Pages

1. Create a repo named `merch-store` in the `Avenues-Robotics` org, and push this folder to it.
2. In the repo, go to **Settings → Pages → Source: Deploy from a branch → `main` / root**.
3. The site will be at `https://avenues-robotics.github.io/merch-store/`. Your `store.json` will be at `https://avenues-robotics.github.io/merch-store/store.json`.

## 3. Set up the Sheet

One Sheet and one script handle both store orders and hat survey votes.

1. Create a new Google Sheet, for example "Avenues Robotics Store".
2. Open **Extensions → Apps Script**. Delete the starter code and paste in all of `apps-script/Code.gs`.
3. At the top of the script, check or set:
   - `CATALOG_URL`: already set to `https://avenues-robotics.github.io/merch-store/store.json`. Change it only if the site lives somewhere else.
   - `SURVEY_URL`: already set to `https://avenues-robotics.github.io/merch-store/hat_survey/survey.json`.
   - `ADMIN_EMAIL`: your email, if you want a copy of every order.
4. Save. In the function dropdown, choose **`setup`** and click **Run**. Approve the permissions it asks for (Sheets, sending email, fetching store.json and survey.json). This creates the **Orders**, **Billing**, **Size Totals**, **Votes**, and **Hat Results** tabs.
5. Click **Deploy → New deployment → type: Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).
6. Paste that URL into **both** `orderEndpoint` in `store.json` and `voteEndpoint` in `hat_survey/survey.json`, then commit and push.

> **School Google accounts** often block the "Anyone" setting. If you don't see it, use a Google account set up for the robotics program instead.

**If you change Code.gs later:** go to **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. This keeps the same URL. A redeploy updates the store and the hat survey together.

## 4. Test it

Place an order on the live site using your own email. Then check that:
- the order shows up on the **Orders** tab (one row per item),
- **Billing** shows one row per order with the amount due,
- **Size Totals** shows the counts,
- the confirmation email arrived.

You can change the **Status** column on the Orders tab (New → Billed → Paid → Delivered). Setting a row to **Cancelled** removes it from Billing and Size Totals.

## Notes

- **Prices are checked on the server.** The script re-prices every order from the live `store.json`, so someone can't change a price in their browser.
- **Adding a product:** add an entry to `store.json` and its images to `img/`. Then use **Team Store → Rebuild Size Totals** in the Sheet.
- **Spam:** a hidden "website" field catches simple bots. If junk orders become a problem, ask about adding an order code.
- **Email limits:** Google allows about 100 emails a day from a free account and 1,500 from a Workspace account. Each order sends 1 email, or 2 if `ADMIN_EMAIL` is set.
- **Testing on your own computer:** run `python3 -m http.server` in this folder and open <http://localhost:8000>. Opening `index.html` directly won't load `store.json`.
- **Image size:** product photos are 1000×1000 WebP. To replace one, keep it square and save it with the same file name.
