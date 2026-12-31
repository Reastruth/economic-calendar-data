# economic-calendar-data

First-reported US economic figures for the Economic Calendar CT app, collected from the agencies that publish them.

`collect.mjs` runs on a schedule through GitHub Actions and saves new figures to `results.json`. The first figure published for each release is kept; later revisions do not replace it.

| Figures | Source |
| --- | --- |
| Retail sales, durable goods orders, building permits, housing starts, new home sales, trade balance | US Census Bureau |
| GDP, core PCE price index | US Bureau of Economic Analysis |
| Unemployment claims | US Department of Labor |
| Federal funds rate (upper end of the target range) | Federal Reserve Board |
| Crude oil inventories, natural gas storage (weekly change) | US Energy Information Administration |

This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.

This product uses the Bureau of Economic Analysis (BEA) Data API but is not endorsed or certified by BEA.

## Upkeep

- Two timers start the workflow: a Cloudflare Worker named `collect-timer` (main) and the schedule in the workflow file (backup, often late). The Worker uses a GitHub token that expires on December 31, 2027.
- API keys are stored as the repository secrets `CENSUS_API_KEY` and `BEA_API_KEY`. Never put them in a file here.
- Release dates in `collect.mjs` end in December 2027 and must match `us-official.ts` in the app.
- To check the source codes, run the **Collect** workflow by hand with the mode set to `probe`.
