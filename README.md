# Codename Duet Assistant

A phone-friendly key card generator for Codenames Duet, with custom grid sizes and adjustable card settings. Unofficial and fan-made; not affiliated with Czech Games Edition.

## How it works

1. The host picks settings and taps **Generate key card**. Their phone shows one side of the card.
2. The host taps **Show QR code for partner**. The partner scans it with their phone camera.
3. The partner's phone opens the other side of the same card, already rotated for someone sitting opposite.

There is no server. A card is fully determined by its settings and a random seed, and the QR code carries both in the link (`/#j=<code>`). This means the link technically contains both sides; the app simply never offers a way to flip.

## Settings

| Setting | Standard game |
|---|---|
| Rows × columns (3–8 each) | 5 × 5 |
| Agents per side | 9 |
| Assassins per side | 3 |
| Shared agents (green on both sides) | 3 |
| Assassin hiding an agent (black on one side, green on the other) | 1 |
| Double assassins (black on both sides) | 1 |

Changing the grid size loads recommended counts scaled from the standard ratios.

## Project layout

- `public/` — the whole site; this folder is what gets deployed
  - `keycard.js` — card generation, share codes and the setup stepper rules (no DOM, covered by unit tests)
  - `app.js`, `index.html`, `styles.css` — the interface
  - `sw.js`, `manifest.webmanifest`, `icons/` — offline support and home-screen install
  - `vendor/qrcode.js` — [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4 (MIT)
- `tests/` — the tests
  - `keycard.test.js` — unit tests for the generator
  - `site.test.js` — checks on the deployed files (offline list, no inline scripts, icons)
  - `e2e/` — browser tests for the interface, run in headless Chrome
- `tools/make_icons.py` — regenerates the icons

## Development

Requires Node 22+ for tests and Python 3 for the local server. The browser tests also need Chrome or Chromium installed (set `CHROME_PATH` if it is somewhere unusual). There is no build step and no dependencies to install.

```sh
npm test            # unit tests: the generator and the deployed files (fast)
npm run test:e2e    # browser tests: the real page in headless Chrome
npm run test:all    # both
npm run coverage    # unit tests with a line coverage report for keycard.js
npm run serve       # serve the site at http://localhost:8000
```

The browser tests start their own local server and a fresh Chrome profile each run, and cover setup, generating, the QR code, sharing, joining from a link, bad links, blocked storage, the screen wake lock and offline use.

A share code must keep producing the same card, because the two phones may be running different cached versions of the site. One unit test pins the cards for known codes; if it fails, generation has changed, so bump `FORMAT` in `keycard.js` rather than updating the expected values.

To try the join flow on a real phone, the phone must be able to reach the site over HTTPS (or use the deployed site); QR links point at whatever address the host has open.

## Deployment

The site is live at https://duetkeycard.com, served as static files by Caddy on a Linode (Ubuntu 24.04).

Every push to `main` deploys automatically: the GitHub Actions workflow in `.github/workflows/deploy.yml` runs the unit and browser tests and, if they pass, copies `public/` to the server. A second workflow, `test.yml`, runs the same tests on the `staging` branch and on pull requests without deploying. It uses a dedicated SSH key that the server restricts to rsync into the site folder. The key, the server address and the server's host key are stored as repository secrets.

To deploy by hand instead, run:

```sh
./deploy/deploy.sh
```

The script reads the destination from `deploy/target` (ignored by git) or the `DEPLOY_TARGET` environment variable, in rsync form such as `user@your-server:/var/www/duetkeycard/`.

- `deploy/Caddyfile` is the server's Caddy config (`/etc/caddy/Caddyfile`). After editing it, copy it to the server and run `sudo systemctl reload caddy`.
- The site lives in `/var/www/duetkeycard` on the server. Root and password logins over SSH are disabled.

If you add or rename files under `public/`, update the `ASSETS` list and bump `CACHE` in `public/sw.js` so offline copies stay complete.

## License

[MIT](LICENSE). The bundled QR code library in `public/vendor/` is also MIT licensed and keeps its own copyright notice.
