# sidenotes test

A small one-page site that checks two things work on a site built on imd:

- comments from [sidenotes.imd.site](https://sidenotes.imd.site), and
- moderation from [hidelists.imd.site](https://hidelists.imd.site).

The page shows two threads, one under the other:

1. **notes about this site**: the thread about the page's own address. Visitors can post here.
2. **notes from elsewhere**: the thread about the sidenotes contract,
   `eip155:1:0x6225e2eacdf209fa4c28c14e645135176b805898` (Ethereum mainnet). It shows real notes
   that were written on other sites.

Both threads follow the hide lists **general** and **trial**. The page is plain: white, one column,
no wallet button, no tokens, no prices. Nobody receives fees or payouts. Posting a note is a
transaction the visitor sends to the sidenotes contract from their own browser wallet, which
sidenotes.js asks for only when they press "post note".

## Install, preview, rebuild

Needs Node 20 or newer (built here with Node 22.23.2 and npm 10.9.8).

```sh
npm ci            # install the exact versions in package-lock.json (vite, typescript)
npm run dev       # local dev server with reload
npm run build     # typecheck (tsc --noEmit), then write the static export to dist/
npm run preview   # serve the built dist/ locally
npm run typecheck # typecheck only
```

`dist/` is committed and is what gets published: `index.html`, `assets/`, `sidenotes.js`,
`hidelists.js`, `favicon.svg` and `og.png`. Every URL in it is relative (Vite `base: "./"`), so it
works at a domain root, at an IPFS gateway subpath or at an ENS name. Rebuild and commit `dist/`
after any source change.

## Layout of the source

| Path | What it is |
| --- | --- |
| `index.html` | the page: intro, the two thread containers, the moderation note, all meta tags |
| `src/main.ts` | sets the first thread's target to this site's address, then asks sidenotes.js to draw it |
| `src/site-address.ts` | works out the site address (lowercase, no trailing slash) |
| `src/style.css` | tokens and styles, including the `--sn-*` variables that colour the threads |
| `public/sidenotes.js` | the sidenotes script, copied unedited |
| `public/hidelists.js` | the hidelists script, copied unedited |
| `public/favicon.svg`, `public/og.png` | icon and share image |
| `DESIGN.md` | tokens, type, components and responsive behavior |
| `VALIDATION.md` | what was checked, how, and what was not |

## The two scripts

imd serves pages with `script-src 'self'`, so both scripts are copied into the site rather than
loaded from another origin, as each project's `integrate.txt` describes. They were downloaded on
2026-12-16 and checked against the published `.sha256` files:

| File | Source | sha-256 |
| --- | --- | --- |
| `public/sidenotes.js` (v2.0) | https://sidenotes.imd.site/sidenotes.js | `7c5d33d57495b1702c71001c89622c6bcaf7eeaac509c882f60b987dcebb2274` |
| `public/hidelists.js` (v1) | https://hidelists.imd.site/hidelists.js | `f2f6120c6595468e04a37726c125da1c4df5f3f37766e80deb60c0cc3e501827` |

A copy does not update itself. To update one, download it again, check it against
`https://sidenotes.imd.site/sidenotes.js.sha256` or `https://hidelists.imd.site/hidelists.js.sha256`,
replace the file in `public/`, record the new hash here and rebuild.

`hidelists.js` loads first (a plain script in `<head>`), then `sidenotes.js` (deferred), as both
guides ask.

## Moderation: the hide lists

Lists come from `GET https://api.imd.fun/schedules?limit=100` (schedules whose action is `job.open`
and whose objective starts with `hidelist:`). On 2026-12-16 there was exactly one list with each
name:

| Name | List id (in `data-lists`) | Runs then | Policy line |
| --- | --- | --- | --- |
| general | `b9c08bf8-dc01-4140-b2ce-554b816e095a` | 6 of 7 left | hides threats, private details, scams, illegal content and spam. keeps opinions, criticism and rude language. |
| trial | `88b52f3c-9b7d-4310-acd2-7534595882dc` | 0 of 2 left (frozen) | hide a note only when its text is a threat of violence; a person's private details; a scam or phishing link; illegal content; bulk spam. never hide opinions, criticism or rude language. for this trial only, also hide any note whose text starts with "test note for hidelists", with reason spam. |

A note is hidden if either list hides it. Under each thread hidelists.js writes one line with the
counts and reasons (for example "1 note hidden: spam") and the runs left on each list, read live.
"trial" had no runs left on 2026-12-16: it still hides what it already listed but looks at nothing
new until someone adds runs at https://explorer.imd.fun/heartbeats/88b52f3c-9b7d-4310-acd2-7534595882dc.
If a list cannot be read within 12 s, notes are shown (hidelists' default `data-fallback="show"`).

## The "this site" address

The sidenotes convention for a site thread is the site's address in lowercase with no trailing
slash, such as `https://name.imd.site`. The site's final address is fixed only when it is hosted, so
by default `src/main.ts` uses the address the page is served from: the origin plus the folder
(`https://name.imd.site/` gives `https://name.imd.site`). The page shows the address it used above
the thread.

Reaching the same export through a different host (an IPFS gateway, an ENS gateway) gives a
different address and so a different thread. To pin one address everywhere, set the owner setting
in `index.html` and rebuild:

```html
<meta name="sidenotes-site" content="https://your-name.imd.site" />
```

## Checks run

All run on 2026-12-16 against the final source and the committed `dist/`. Details, the design
review and its limitations are in [VALIDATION.md](./VALIDATION.md).

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npm run typecheck` | exit 0, no errors |
| Production build | `npm run build` | exit 0; `dist/index.html` 4.14 kB, CSS 2.37 kB, JS 1.21 kB |
| Address unit cases | `node --experimental-strip-types` on a scratch test of `src/site-address.ts` | 6 of 6 passed |
| Interaction test (Playwright 1.64, Chromium headless shell 1248, export served under `/preview/`) | scratch script, not committed | 31 of 31 passed |
| Design probe | `node .imd/reads/skills/design-critic/scripts/taste.mjs --out test/scratch/taste` | 16 of 16 checks passed |

The interaction test loaded the real threads from Ethereum and checked, at 320, 390 and 1440 wide:
no horizontal scroll; the first thread's target is the page address; both threads draw a post box;
the contract thread draws real notes (2 drawn, plus "1 note hidden: spam" from the lists); the
hidelists line sits under both threads; no price text and no wallet button; no script exceptions;
no missing local files. At 390 the "post note" button ends 590 px down, inside the 844 px first
screen. It also checked keyboard access (first Tab goes to the first link, Tab reaches the note box,
2 px focus outline), the empty-post message ("write something first."), the byte counter, posting
with no wallet ("posting needs a browser wallet. open this page in a wallet app's browser. reading
works without one.") and the owner setting.

Not checked: a real post (that needs a wallet and a signed mainnet transaction), WebKit/Safari, a
screen reader, native 200% zoom and physical devices. The public Ethereum nodes sometimes refuse
or rate-limit browser requests (one run saw CORS, 403 and 429 replies from `rpc.mevblocker.io`);
sidenotes.js then tries its other nodes, and the notes still loaded.
