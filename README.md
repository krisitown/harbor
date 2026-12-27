# Harbor — Portfolio Review

Harbor is a zero-build, public static web app for requesting a portfolio review. It uses vanilla HTML, CSS, and ES modules and is intended to be deployed with GitHub Pages.

## Local preview

Serve this directory with any static file server, then open `index.html` through that server. The default API base URL is `http://127.0.0.1:18130`; Supabase and Turnstile values are empty by default. If Supabase is not configured, a setup notice explains that sign-in is unavailable while the interface remains inspectable.

To enable authentication and CAPTCHA, edit `config.js` locally with public values:

```js
window.HARBOR_CONFIG = Object.freeze({
  API_BASE_URL: "http://127.0.0.1:18130",
  SUPABASE_URL: "https://your-project.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "your-public-anon-key",
  TURNSTILE_SITE_KEY: "your-public-site-key",
});
```

Only publishable Supabase keys and public site keys belong in this file. Never put service-role keys, private hostnames, cookies, or personal paths in the repository.

## How it works

- Sign-in uses Supabase Auth REST email OTP endpoints directly. The access and refresh tokens are kept in `sessionStorage`, and API requests use `Authorization: Bearer <access_token>` with `credentials: "omit"`.
- A refresh token is used automatically after an API `401`, followed by one retry of the original request.
- Portfolio submissions use multipart form data with either a file (10 MiB maximum) or pasted holdings (64 KiB maximum). An optional focus question is limited to 500 characters.
- Active requests poll every 10 seconds. Ready reports are rendered through an escaping Markdown renderer; raw HTML is never trusted.
- Turnstile is loaded dynamically only when a site key is configured.

## Tests

No npm install or build step is required. With Node.js 26 or a compatible modern Node release, run:

```bash
node --check config.js && node --check lib.js && node --check app.js && node --test tests/smoke.test.mjs
```

The tests use only `node:test` and `node:assert/strict`.

## GitHub Pages deployment

Push to `main` or dispatch `.github/workflows/deploy-pages.yml`. The workflow checks the source, copies the five static runtime files into `_site/`, generates `_site/config.js` with Node `JSON.stringify`, and deploys through the official Pages actions.

Set these GitHub repository variables for the deployed site:

- `HARBOR_API_BASE_URL`
- `HARBOR_SUPABASE_URL`
- `HARBOR_SUPABASE_PUBLISHABLE_KEY`
- `HARBOR_TURNSTILE_SITE_KEY`

In GitHub, open **Settings → Pages → Build and deployment → GitHub Actions** if Pages is not already configured.

## Privacy

Remove or crop out account numbers and personal names before uploading. Raw files are deleted automatically after parsing by the review service.

## License

Apache-2.0. See [LICENSE](./LICENSE).
