# Hat Survey

A one-page form where students and families vote for up to 5 of the 24 hat designs. Each vote is saved to a Google Sheet, which shows the totals.

```
hat_survey/
  index.html     the survey page
  survey.json    hats, names, teams, max picks, open/closed  ← edit this one
  hats/          web-sized hat images (hat-01.webp … hat-24.webp)
  img/           original PNG artwork (not published; see .gitignore)
apps-script/Code.gs        backend shared with the store (orders + votes)
```

Once the main site is on GitHub Pages, the survey is at `https://avenues-robotics.github.io/merch-store/hat_survey/`.

## 1. Edit `survey.json`

- **hats**: each hat's name and color label. The `id` matches the image file (`id: 7` → `hats/hat-07.webp`). `wide: true` gives a hat a wide card, which the team-color lineups use.
- **groups**: the section headings on the page (Trucker hats, Beanies, and so on).
- **maxPicks**: how many hats each person can choose. The default is 5.
- **teams**, **roles**, **likelyChoices**: the choices shown in the "About you" section. `likelyChoices` is the answer list for "How likely are you to buy a hat?".
- **deadline**: for example `"2026-12-12T23:59:00-05:00"`, or `""` for no deadline. **surveyOpen: false** closes voting right away.
- **voteEndpoint**: paste your Apps Script URL here (step 2). It's the same URL as the store's `orderEndpoint`. Until you set it, the page runs in **demo mode**, where votes aren't saved.

## 2. Set up the Sheet

Votes go into the same Google Sheet as store orders, on their own **Votes** and **Hat Results** tabs. Follow step 3 of the main [README](../README.md):

- In `apps-script/Code.gs`, `SURVEY_URL` is already set to `https://avenues-robotics.github.io/merch-store/hat_survey/survey.json`. Change it only if the site lives somewhere else.
- Run **`setup`** to create the tabs.
- Paste the deployment URL into `voteEndpoint` here as well as `orderEndpoint` in `store.json`.

If the store Sheet is already set up, paste in the new `Code.gs`, run `setup` again, and redeploy as a **new version** (Deploy → Manage deployments → ✏️). The URL stays the same, and the existing order tabs are kept.

## Reading the results

- **Votes**: one row per hat picked, with the voter's name, Student or Parent/family member, team, and how likely they are to buy a hat (last column; blank for votes sent before that question was added). A person who picks 5 hats gets 5 rows with the same Response ID.
- **Hat Results**: the vote count for each hat, overall, Students vs. parents/family members, and per team. A ranked list sits to the right, and the top cell shows how many people voted. Further right, **Likely to buy a hat?** counts each person once per answer.
- **Duplicate votes:** the page tells someone if they've already voted on that device, but nothing stops a second submission. To check, sort **Votes** by Name. Deleting a person's extra rows updates **Hat Results** automatically.
- If you add or rename hats in `survey.json`, use **Store + Survey → Rebuild Hat Results from survey.json** in the Sheet.

## Testing on your own computer

From the main site folder, run `python3 -m http.server` and open <http://localhost:8000/hat_survey/>. Opening `index.html` directly won't load `survey.json`.
