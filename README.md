# Powell’s Art for Humans

Kom Powell’s teaching site and portfolio. Express renders the public galleries and serves a Vue editor at `/admin/`. Both collections start empty. The illustration on the homepage is decorative.

## Local development

Use the Node and npm versions in `.node-version` and `package.json`.

```sh
npm ci --include=optional
npm run dev
```

Open `http://127.0.0.1:4173/`. Public pages work without an editor password. To enable local sign-in, supply a unique 16–256 character password to `npm run --silent password` on standard input. Set `GALLERY_PASSWORD_HASH` to its output before starting the app. For example, in Bash:

```bash
read -r -s -p "Local gallery password: " password
printf '\n'
GALLERY_PASSWORD_HASH=$(printf '%s' "$password" | npm run --silent password)
unset password
export GALLERY_PASSWORD_HASH
npm run dev
```

The preview uses `.local-data/` unless `GALLERY_DATA_DIR` names an absolute private directory. Test credentials are generated in memory. The service has one editor account. Sessions expire after four hours and are invalidated on restart.

## Managing photos

Choose either Kom’s artwork or the Orem Rehab art club. Upload one still JPEG, PNG or WebP at a time, up to 16 MiB, 50 megapixels and 16,000 pixels on either axis. Add a title and accessible image description. Medium is optional.

Saving the upload makes a private draft. Review the image and details and confirm permission before publishing. Keep names and private information about participants out of club photos and descriptions. Editing resets the permission check. Saving a published entry privately removes it from both the page and public image URLs. Only drafts can be deleted.

The private SQLite database contains metadata and two WebP versions without source metadata. Keep original files separately. The library accepts up to 500 entries and 1 GiB of image data. It reserves 256 MiB of free space. Back up the database consistently, including any active journal, before changing releases.

## Configuration

The public contact form sends plain text through authenticated SMTP. Configure a single private recipient in `CONTACT_TO_EMAIL`, a verified sender in `CONTACT_FROM_EMAIL`, and protected `CONTACT_SMTP_HOST`, `CONTACT_SMTP_PORT` (465 for implicit TLS or 587 for required STARTTLS), `CONTACT_SMTP_USER` and `CONTACT_SMTP_PASS`. Production requires these settings. Development leaves delivery disabled. The visitor’s email is the reply address. The app stores no inquiry content. Each verified client has three submissions per 15 minutes, with 40 per hour overall. Confirm relay acceptance and inbox delivery through the protected workflow.

Only the canonical public homepage sends a pageview to the separate Analytics service. It excludes form fields, query strings, fragments, referrers and editor activity, and honors Do Not Track and Global Privacy Control.

Production uses one loopback Node service. Its environment supplies `PORT`, `NODE_ENV=production`, `GALLERY_PASSWORD_HASH` and `GALLERY_DATA_DIR`. Keep state outside the release tree in an owner-only directory. Serve every path through the application, including the dynamic home page and the media routes. The runtime contract is in [deploy/runtime-artifact.json](deploy/runtime-artifact.json).

Login throttling uses the client address forwarded by the immediate loopback proxy. Only that socket hop is trusted. The proxy must replace `X-Forwarded-For` with the verified connecting address or append that address after caller-supplied values. Production login rejects a missing, invalid or loopback client address. Each IPv4 address or IPv6 /64 has its own eight-attempt, 15-minute window. Clients sharing that address range share the window. One password verification runs at a time, and client history is bounded to 1,024 records. Development uses the socket address and ignores forwarding headers.

## Checks and release

```sh
npm run verify
npm run audit
npm run audit:production
npm audit signatures
npm run test:e2e
```

The browser suite uses Chrome on macOS and Playwright Chromium on Linux. Install Chromium with `npm exec -- playwright install chromium` if needed. Browser traffic stays on loopback. Set `PLAYWRIGHT_OUTPUT` to retain screenshots or `TEST_COLLECTOR_PORT` to exercise a local test collector.

The Linux ARM64 job builds an archive from a clean locked install. A separate isolated test runs the unpacked archive, checks all files after copying, exercises publication and recovery, and produces checksums and an acceptance receipt. The container is only for tests. The first release rehearses an upgrade using independent installations of the same version.

For a verified release the source commit, annotated tag, runtime manifest, provenance, accepted archive and SHA-256 checksums must agree. The runtime requires the declared host capabilities. Host activation is separate from source publication.
