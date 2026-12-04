---
name: html-report
description: Build one self-contained HTML report (screenshots embedded, opens offline) from the last Playwright run, to send to the team on Teams / mail / Jira. Use when the user asks for an "HTML report", "report to show the team", "export the result", "báo cáo HTML", or wants to share a test run without the Playwright report folder.
---

# Last run → one HTML file for the team

Works for any app under `projects/<app>/`. Input is the JSON result each app's
`playwright.config.ts` already writes (`projects/<app>/test-results/results.json`); nothing to add to tests.

## 1. Run the tests (if there is no fresh run)

Ask before running against a shared environment (test / UAT). For screenshots in the report, run with `EVIDENCE=1`:

```bash
EVIDENCE=1 TARGET_ENV=test APP=em npx playwright test -c projects/em tests/payment/make-payment.spec.ts
```

Each run overwrites `results.json`, so build the report right after the run you want to show.

## 2. Build the report

```bash
npm run report -- --app em --title "Make Payment: PAY-001/003/005/007" --env "test env (qa.newem)"
```

| Option | Default | |
|---|---|---|
| `--app` | `em` | app folder under `projects/` |
| `--grep` | all | regex on the test title, e.g. `PAY-00[13]` |
| `--title` | `<APP> automation report` | page heading |
| `--env` | `$TARGET_ENV` or `test` | environment label in the header |
| `--notes` | none | one paragraph under the summary (scope, known gaps) |
| `--images` | `all` | `key`: no before/after pairs (smaller file); `none`: text only |
| `--in` | `projects/<app>/test-results/results.json` | another JSON result (e.g. a CI artifact) |
| `--out` | `projects/<app>/reports/<app>-report-<time>.html` | git-ignored folder |

The script prints the path, the test counts and the file size.

## 3. What the page shows

- Summary: passed / failed / skipped, number of cases, run time, one row per test (case, variant, source TC, result, time).
- Per test, from the framework's own data:
  - `testCase()` annotations: `tc`, `source`, `jira` in the header; `data` as **Test data**;
    `environment` and any other annotation (e.g. `lock`) as **Environment notes**.
  - Steps (`test.step`) with times; nested steps folded; the failing step in red.
  - The error message when a test failed.
  - Screenshots from `evidence()`; `<name>_before_<area>` / `<name>_after_<area>` pairs shown side by side, folded.
  - Markdown attachments as tables (`check-areas.md`: changed rows highlighted).
  - Traces and videos are left out: use `npx playwright show-report projects/<app>/playwright-report` for those.

## 4. Share it

- Size: with `EVIDENCE=1` expect ~5–8 MB per test. Teams and mail take up to ~25 MB; above that use `--images key`
  or `--grep` to split by case.
- Check the page before sending: personal data in screenshots is masked by `evidence()`, but the
  **Test data** list prints apartment / contact names created by the test.
- Never commit the HTML (`projects/*/reports/` is git-ignored).
