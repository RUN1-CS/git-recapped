# Git Recapped

A small, browser-based dashboard for exploring a GitHub account's public activity for a selected year. It summarizes commits, pull requests, issues, reviews, contribution streaks, coding times, repositories, and estimated lines of code.

The site calls the GitHub REST API directly from your browser. You can use it without signing in; optionally enter a personal access token in the form to increase GitHub API rate limits. The token is only used in the browser and is not sent to this project or stored by the application.

## Requirements

- Node.js 22 or newer
- npm

## Run locally

Install dependencies and build the static site:

```sh
npm ci
npm run build
```

The generated site is written to `dist/`. Serve that directory with any static file server to try it locally. For example:

```sh
npx serve dist
```

To edit the application, change `scripts/index.ts`, `index.html`, or the files in `styles/`, then run `npm run build` again.

## Deploy to GitHub Pages

The workflow in `.github/workflows/deploy-pages.yml` builds and deploys the site when changes are pushed to `main`. You can also start a deployment manually from the repository's **Actions** tab.

For the first deployment, open **Settings → Pages** and set the build and deployment source to **GitHub Actions**. The workflow uploads the generated `dist/` directory and publishes it to Pages.

## Notes

- Activity and line counts are estimates based on publicly available GitHub data.
- GitHub applies API rate limits. The optional token can increase them; completed requests are cached in your browser.
- The application excludes lockfiles, minified JavaScript and CSS, and common build/vendor directories from its lines-of-code estimate.
