# Moving K Desktop to https://desktop.kdigitalfreedom.app/

A browser keeps accounts, chats and settings per address. A plain redirect from desktop.kachat.app would
look like every account was lost, so the old address keeps serving K's build and hands accounts over
(`ui/origin-migration.js`). Both addresses are the same Cloudflare Pages project: one push updates both.

## Order

1. **Push the build with the move in it, switched off** (`MOVE_SWITCHED_ON = false`). Nothing changes for
   anybody.
2. **Cloudflare, Pages project of desktop.kachat.app > Custom domains > Set up a custom domain:**
   `desktop.kdigitalfreedom.app`. Keep desktop.kachat.app. Cloudflare adds the DNS record and the certificate.
3. **Cloudflare, kdigitalfreedom.app > Security > WAF > Rate limiting rules:** the same `/nc-proxy/` rule as
   on kachat.app (docs/CLOUDFLARE_PAGES.md).
4. **Check the new address:** `/version.json`, the headers, `/nc-proxy/__probe` (`kachat-proxy`),
   `/nc-proxy/__swap` (`on`). No `Cross-Origin-Opener-Policy` header on either address: it cuts the hand-off.
5. **Try a move on the live sites:** `https://desktop.kachat.app/?move=1` shows the move screens to that page
   load only. Sign in at the new address with the same password.
6. **Switch on:** `MOVE_SWITCHED_ON = true`, new build, push. From then on the old address offers the move.
7. **Point the links at the new address:** the website and share pages (KaChat-Home-Website), `DESKTOP_URL` of
   K-iPhone's web server, the K Extension's relay and explorer address.

Going back: set `MOVE_SWITCHED_ON` to false and push. The old copy stays until each person removes it.

## Keep desktop.kachat.app

Don't turn it into a redirect. Whoever hasn't moved can only reach their accounts there, and installed K
Extensions call its `/nc-proxy` until they update.

## What the old address does once switched on

- New address doesn't answer: K opens at the old one, as before.
- No accounts: goes to the new address. A link opened there (a gift, a room) goes along.
- Accounts: "K has moved" with "Move my accounts", or "Not now", which opens K there for that tab.
- Moved already: a link to the new address, "Remove K data from the old address", "Move my accounts again".

## What doesn't move

Staying signed in (the password is asked once), Face ID / Touch ID unlock and notifications (turned on again
there), the installed app (installed again), caches. A Home Screen app on iPhone or iPad can't hand over: it says
to write down the words or export a backup.

## Trying it locally

Build with `VITE_KACHAT_MIGRATE_FROM=http://localhost:5174 VITE_KACHAT_MIGRATE_TO=http://localhost:5176`, serve
it on both ports, and open `http://localhost:5174/?move=1` in a browser that opens new windows.
