# economic-calendar-data

First-reported US economic figures for the Economic Calendar CT app, collected from the agencies that publish them.

`collect.mjs` runs on a schedule through GitHub Actions and saves new figures to `results.json`. The first figure published for each release is kept; later revisions do not replace it.

| Figures | Source |
| --- | --- |
| Retail sales, durable goods orders, building permits, housing starts, new home sales, trade balance | US Census Bureau |
| GDP, core PCE price index | US Bureau of Economic Analysis |
| Unemployment claims | US Department of Labor |

This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.

This product uses the Bureau of Economic Analysis (BEA) Data API but is not endorsed or certified by BEA.

## Upkeep

- API keys are stored as the repository secrets `CENSUS_API_KEY` and `BEA_API_KEY`. Never put them in a file here.
- Release dates in `collect.mjs` end in December 2027 and must match `us-official.ts` in the app.
- To check the source codes, run the **Collect** workflow by hand with the mode set to `probe`.
