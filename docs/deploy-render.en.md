# Deploying to Render

[日本語](deploy-render.md)

OpenSCQ30 Web runs entirely in the browser. The browser's Web Serial API handles Bluetooth communication, so the host only needs to serve static files over HTTPS. No server process or database is required.

> Web Serial requires a secure context (HTTPS or `http://localhost`). Render serves `*.onrender.com` over HTTPS by default.

| Method | Prerequisites | Deploy trigger | When to use it |
| --- | --- | --- | --- |
| [A. Dashboard](#a-dashboard) | Render account | Push | Simplest option |
| [B. Deploy Hook](#b-deploy-hook) | Existing service | On demand, including from CI | Deploy after checks pass |
| [C. Render API](#c-render-api) | API key | Push | Provision from a script or infrastructure tooling |
| [D. Render CLI](#d-render-cli) | CLI token | Push | Work from a terminal |
| [E. Blueprint](#e-blueprint) | GitHub connection | Push | Use the repository's `render.yaml` |

## A. Dashboard

Create a Static Site manually using the following settings. This method does not use `render.yaml`.

1. Open the [Render dashboard](https://dashboard.render.com/), then select **New +** → **Static Site**.
2. Use **Connect a Git provider** to connect GitHub and choose `shunichi19990314-oss/openscq30-web`.
3. Enter the settings below.

   | Setting | Value |
   | --- | --- |
   | Name | `openscq30-web` (or a name of your choice) |
   | Region | A nearby region, such as Singapore or Tokyo |
   | Branch | `main` |
   | Root Directory | Leave blank to use the repository root |
   | Runtime | **Node** |
   | Build Command | `npm ci && npm run build` |
   | Publish Directory | `dist` |
   | Plan | **Free** |

4. Under **Advanced** → **Environment Variables**, set `NODE_VERSION` to `20.17.0`. An older default version may fail to build.
5. Select **Create Static Site**. Render assigns `https://<name>.onrender.com` after the first deployment and redeploys on later pushes to `main`.

### Add headers and an optional SPA rewrite

A manually created site does not inherit headers from `render.yaml`. Add them under **Settings** → **Headers & Routes** or **Rewrites and Redirects**, as appropriate.

- Set `Content-Security-Policy` to `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'`.
- Set `Permissions-Policy` to `serial=(self), bluetooth=(self)`.
- Optionally rewrite `/*` to `/index.html`. The app has one route.

The app works with or without this CSP because it uses no external scripts, fonts, or network endpoints.

## B. Deploy Hook

A deploy hook starts a deployment on an existing service at a time you choose, such as after GitHub Actions tests pass.

1. In the Render dashboard, open the service's **Settings** and copy its **Deploy Hook** URL. Treat the URL as a secret.
2. In the GitHub repository, go to **Settings** → **Secrets and variables** → **Actions** → **New repository secret**. Save the URL as `RENDER_DEPLOY_HOOK_URL`.
3. Call the hook from the workflow.

```yaml
# .github/workflows/deploy.yaml
name: deploy
on:
  push:
    branches: [main]

jobs:
  test-then-deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm }
      - run: npm ci
      - run: npx tsc --noEmit
      - run: npm test
      - name: Trigger Render deploy
        env:
          deploy_url: ${{ secrets.RENDER_DEPLOY_HOOK_URL }}
        run: curl -fsS "$deploy_url"
```

You can also trigger the hook manually from a shell.

```bash
curl "https://api.render.com/deploy/srv-XXXX?key=YYYY"
# → 200 {"deploy":{"id":"dep-..."}}  = デプロイ開始
# → 202 = 別のデプロイが実行中（完了後に順次実行）
```

Append `&ref=<commit-sha>` to deploy a specific commit. Set **Settings** → **Auto-Deploy** to **No** if you want to deploy through hooks or the manual Deploy button only.

## C. Render API

1. Create an API key in the [Render dashboard](https://dashboard.render.com/account/api-keys).
2. Find the workspace ID (`ws-XXXX`) in the **Workspace Settings** URL.
3. Create the service.

```bash
export RENDER_API_KEY=rnd-XXXXXXXX
export OWNER_ID=ws-XXXXXXXX

curl -sS -X POST "https://api.render.com/v1/services" \
  -H "Authorization: Bearer $RENDER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "static_site",
    "name": "openscq30-web",
    "ownerId": "'"$OWNER_ID"'",
    "repo": "https://github.com/shunichi19990314-oss/openscq30-web",
    "branch": "main",
    "autoDeployTrigger": "commit",
    "envVars": [{ "key": "NODE_VERSION", "value": "20.17.0" }],
    "staticSiteDetails": {
      "buildCommand": "npm ci && npm run build",
      "publishPath": "dist",
      "pullRequestPreviewsEnabled": "yes"
    }
  }'
```

The response includes the public site URL in `service.serviceDetails.url` and the dashboard URL in `service.dashboardUrl`. The first build starts on creation. To deploy again, use `POST /v1/services/{id}/deploys`. To check deploy status, use `GET /v1/services/{id}/deploys`.

If GitHub is not connected, first install the GitHub app from the Render dashboard and grant it access to the repository.

## D. Render CLI

The official Render CLI is a Go binary. The commands below install the CLI, authorize it in the browser, select a workspace, create a service in non-interactive mode, and wait for deployment. You can also use the CLI to validate `render.yaml` before applying a Blueprint and to read service logs.

```bash
# インストール（いずれか）
brew install render                                   # macOS
winget install render.cli                             # Windows
curl -fsSL https://raw.githubusercontent.com/render-oss/cli/refs/heads/main/bin/install.sh | sh

render login                 # ブラウザで Authorize CLI
render workspace set         # 対象ワークスペースを選択

# サービス作成（非対話モードのみ）
render services create \
  --repo https://github.com/shunichi19990314-oss/openscq30-web \
  --name openscq30-web

# デプロイのトリガーと完了待ち
render deploys create srv-XXXX --wait

# render.yaml の構文チェック（Blueprint を使う前に確認できる）
render blueprints validate ./render.yaml

# ログ確認
render logs srv-XXXX
```

## E. Blueprint

The repository includes a Blueprint in `render.yaml`. It defines the build command, publish directory, response headers, SPA rewrite, and `NODE_VERSION`.

In the dashboard, choose **New +** → **Blueprint**, select the repository, then select **Apply**. The Blueprint keeps headers and rewrite rules in version control. It produces the same build as the manual Dashboard method.

## PWA and caching

`render.yaml` sets the following cache policies so Service Worker updates can reach users.

| Path | Cache-Control |
| --- | --- |
| `/sw.js`, `/index.html`, `/manifest.webmanifest` | `no-cache` |
| `/assets/*` | `public, max-age=31536000, immutable` |
| Other paths | Default |

In DevTools → **Application**, verify that the Service Worker is `activated & running` and that the manifest recognizes the 192×192 and 512×512 PNG icons (any and maskable). The app can then be installed from Chrome, Edge, or Chrome on Android and opened offline after the first visit.

## Verify the deployment

1. Open the published URL in Chrome or Edge. Use Chrome on Android.
2. Check that the home page shows the **Connect earbuds** button and the browser requirements checklist.
3. Pair the earbuds in the operating system. Select **Connect earbuds**, then choose the Soundcore entry.
4. Check that the settings screen appears after the device connects.

Open **F12** → **Console** on the page to inspect Web Serial errors. If `navigator.serial` is `undefined`, the browser does not support Web Serial or the page is outside a secure context.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `npm ci` fails | Check that `package-lock.json` is committed and that `NODE_VERSION` uses Node 20. |
| The site returns 404 | Set Publish Directory to `dist` (or `./dist`). |
| The page is blank | Check whether the build set `BASE_PATH`. A Render site at the domain root does not need it. |
| The browser cannot connect | Use Chrome, Edge, or Chrome on Android. Safari, Firefox, and iOS browsers are unsupported. |
| Web Serial requires a secure context | Open the site over HTTPS or use `localhost` for local testing. |
| The port picker is empty | Pair the earbuds in the OS and close any official app or desktop app holding the RFCOMM connection. |
| The app connects but cannot read state | Firmware may differ. Capture the hex from the Communication Log, especially the `01 01` response, and include it in a GitHub issue. |

For GitHub Pages, Cloudflare Pages, Netlify, Vercel, your own nginx server, or local hardware testing without deploying, see [Hosting outside Render and running locally](deploy-other-platforms.en.md).
