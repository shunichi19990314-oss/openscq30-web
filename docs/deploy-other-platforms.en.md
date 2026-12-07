# Hosting outside Render and running locally

[日本語](deploy-other-platforms.md)

OpenSCQ30 Web consists of static files. Any host that can serve the files over
HTTPS can run it. The app needs no server code, database, or secrets.

```bash
npm ci
npm run build      # -> dist/  （型チェック込み）
```

Serve the generated `dist/` directory. The build includes the type check.

> **Web Serial requirements**
> Use a secure context (HTTPS or `http://localhost`) with Chrome or Edge 117+
> on desktop, or Chrome 138+ on Android. Safari, Firefox, and iOS browsers
> cannot connect to the earbuds.

## 0. Test with your earbuds locally

Browsers treat `http://localhost` as a secure context, so you can connect to
your P30i before deploying the app.

```bash
npm ci
npm run dev        # http://localhost:5173
```

Open `http://localhost:5173` in Chrome or Edge. Pair your P30i in the operating
system's Bluetooth settings first, then select the earbuds in the app.

Use HTTPS when accessing the app from another device on your network. The
address `http://192.168.x.x` remains insecure when you run `npm run dev -- --host`.
Use an HTTPS tunnel such as Cloudflare Tunnel or deploy to one of the hosts below.

## 1. GitHub Pages

GitHub Pages serves the app over HTTPS. The repository includes
`.github/workflows/pages.yaml`.

1. Set **Settings → Pages → Build and deployment → Source** to **GitHub Actions**.
2. Open **Actions**, select the `pages` workflow, and choose **Run workflow**.
   The checked-in workflow uses a manual trigger. To deploy on every push to
   `main`, add the push trigger described in the workflow comments.
3. Open `https://<user>.github.io/openscq30-web/` after the deploy finishes.

Project sites live under a subpath. The workflow sets `BASE_PATH` during the build.

```bash
BASE_PATH=/openscq30-web/ npm run build
```

Leave `BASE_PATH` unset when the site is served at the root of
`https://<user>.github.io/` or a custom domain.

## 2. Cloudflare Pages

1. At https://dash.cloudflare.com/, choose **Workers & Pages → Create → Pages → Connect to Git**.
2. Select the repository and enter the build settings.

   | Setting | Value |
   | --- | --- |
   | Framework preset | **Vite** |
   | Build command | `npm run build` |
   | Build output directory | `dist` |
   | Node version | Set `NODE_VERSION` to `20` or `22` |

3. Choose **Save and Deploy** and open `https://<project>.pages.dev`.

Cloudflare Pages builds on pushes and can create a preview URL for each PR.

## 3. Netlify

1. At https://app.netlify.com/, choose **Add new site → Import an existing project**.
2. Enter the build settings.

   | Setting | Value |
   | --- | --- |
   | Build command | `npm run build` |
   | Publish directory | `dist` |
   | Node version | Set `NODE_VERSION` to `20` |

3. Choose **Deploy site** and open `https://<site>.netlify.app`.

You can also put these settings in `netlify.toml`.

```toml
[build]
  command = "npm run build"
  publish = "dist"

[build.environment]
  NODE_VERSION = "20"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
```

## 4. Vercel

1. Import the repository at https://vercel.com/new. Vercel detects the **Vite** preset.
2. Set the build command to `npm run build` and the output directory to `dist`.
3. To use Node 20, choose 20.x under **Settings → General → Node.js Version**.

The deployed site is available at `https://<project>.vercel.app`.

## 5. Run your own server with nginx

Copy `dist/` to the server and serve it over HTTPS.

```nginx
server {
    listen 443 ssl http2;
    server_name openscq30.example.com;

    # Web Serial requires HTTPS. Get a certificate with certbot or similar.
    ssl_certificate     /etc/letsencrypt/live/openscq30.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/openscq30.example.com/privkey.pem;

    root /var/www/openscq30-web/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    # 任意:  assets は長期キャッシュ、index.html はキャッシュしない
    location /assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }
    location = /index.html {
        add_header Cache-Control "no-cache";
    }
}
```

To update, rebuild with `npm run build` and replace the server's `dist/`
directory (`rsync -a --delete dist/ server:/var/www/openscq30-web/dist/`).

## 6. Serve the build with Docker

```dockerfile
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
```

```bash
docker build -t openscq30-web .
docker run -p 8080:80 openscq30-web
```

Chrome on the same machine can use Web Serial at `http://localhost:8080`.
For access from another machine, terminate TLS at a reverse proxy or use
another HTTPS endpoint.

## Hosting checklist

| Setting | What to check |
| --- | --- |
| HTTPS | Use an HTTPS host or provide a certificate. |
| Deployment under a subpath | Set `BASE_PATH` when building, as on a GitHub Pages project site. |
| Embedded iframe | The embedding page must allow Web Serial with `allow="serial"`. |
| Service worker | Serve `sw.js` and `index.html` with the cache rules below. |
| Authentication | The app requires no sign-in. User data stays in the browser's `localStorage`. |
| CORS and backend | The app needs no backend to communicate with the earbuds. |

## Make service worker updates reach clients

The app ships `sw.js`. Set `sw.js` and `index.html` to `no-cache` so the
browser checks for updates after a deployment. Hashed assets can be cached
for longer because a changed file gets a new URL.

```nginx
location = /sw.js        { add_header Cache-Control "no-cache"; }
location = /index.html   { add_header Cache-Control "no-cache"; }
location /assets/        { add_header Cache-Control "public, max-age=31536000, immutable"; }
```

For Netlify, Cloudflare Pages, or Vercel, apply equivalent rules in the
dashboard or in `netlify.toml`, `_headers`, or `vercel.json`, respectively.

## Verify the deployed site

1. Open the page and check `navigator.serial` in the DevTools console. If it
   is `undefined`, check browser support and whether the page uses a secure context.
2. Check that the connect button and browser requirements checklist appear.
3. Pair the earbuds in OS settings, click the connect button, and check that
   Soundcore appears in the device chooser.
4. After connecting, check that the battery level, serial number, and firmware
   version appear.
5. Change the EQ preset and check for an outgoing `02 83` entry in the
   communication log.
