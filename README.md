# Limiter

> Set a daily time budget per website. When it runs out, a black hole swallows
> the page until midnight resets your day.

Limiter is a Chrome extension for people who already know which sites eat their
day. Pick a website, give it a daily budget in minutes, and browse normally. The
moment you cross your limit, the page collapses into a black hole and leaves you
staring into the void — with a live countdown to midnight, when your time resets
and the site returns.

A greyed-out "blocked" page is easy to ignore. A page being swallowed by a black
hole is not.

**[Get Limiter on the Chrome Web Store](https://chromewebstore.google.com/detail/pkfpgkdgkohjbfcmfgndicepmhhellgm)**

![The void screen](docs/screenshot-void.png)

![Popup control panel](docs/screenshot-popup.png)

## Features

- **Per-site daily limits** — set a budget in minutes for any website.
- **Attention-accurate tracking** — time counts only while a site is in your
  active, focused tab, and pauses the moment you step away.
- **A gentle warning** — the screen edges dim one minute before your time runs out.
- **The void** — when the budget hits zero, a black-hole animation takes the page
  until local midnight.
- **A fresh start every day** — budgets reset automatically at midnight.

## Getting started

1. Install Limiter from the [Chrome Web Store](https://chromewebstore.google.com/detail/pkfpgkdgkohjbfcmfgndicepmhhellgm).
2. Click the Limiter icon in your toolbar, then add a site (e.g. `youtube.com`)
   and a daily budget in minutes.
3. Browse as usual. When your time is up, the void takes over.

## Privacy

Limiter is built to stay out of your business:

- **Everything stays on your device.** No accounts, no servers, no sync.
- **No analytics, ads, or tracking**, and no browsing history collection —
  Limiter only ever counts time for the specific sites you choose to limit.
- **Per-site by design.** Limiter asks for access to a website only at the
  moment you add a limit for it, and releases that access when you remove the
  limit. It never requests blanket access to every site you visit.

Read the full [Privacy Policy](https://grapes-labs.github.io/limiter/privacy-policy.html).

## Support

Found a bug or have an idea? [Open an issue](https://github.com/grapes-labs/limiter/issues).

## License

Copyright (C) 2026 Hoa Nguyen

Limiter is free software: you can redistribute it and/or modify it under the terms of the [GNU General Public License v3.0](LICENSE).
