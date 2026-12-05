# Pit Stop

A capped, finite daily feed. Static files plus one fetch script. No dependencies.

## Run

```bash
node scripts/fetch.mjs   # pull every source into public/feed.json
node scripts/serve.mjs   # http://localhost:4173  (add --lan to open it from a phone on the same Wi-Fi)
```

Node lives at `~/.local/node/bin/node` on this laptop. Add it to your PATH or use the full path.

## Files

| File | What it is |
| --- | --- |
| `sources.json` | The source library. Edit this to add or remove feeds. |
| `scripts/fetch.mjs` | Fetcher. Failed feeds are logged to `fetch.log` and keep their last good items. |
| `public/config.json` | Daily allowance (45 min), default category mix, and `endless` (true = keep scrolling, cards arrive in batches of `deckSize`; false = a fixed deck of `deckSize` cards a day). Deliberately not editable in the app. `"testMode": true` turns off the lock and adds a refresh button; set it to `false` before real use. |
| `public/feed.json` | Fetcher output. The app reads only this. |
| `public/` | The whole app. Deploy this folder as static files. |

## Adding a source

- Article or podcast: `{"id": "...", "name": "...", "category": "...", "type": "article" | "podcast", "url": "<feed url>"}`
- YouTube: `{"id": "...", "name": "...", "category": "...", "type": "youtube", "channelId": "UC...", "shorts": true}`
  (`shorts` is optional and adds the channel's Shorts as vertical cards.)

## How the limits work

- The deck is built once per day from followed sources, to the category mix, and then frozen. Mix and follow changes rebuild only the cards not yet reached that day; the total never grows. Votes take effect whenever a deck is built.
- Time counts while the app is on screen, or while a podcast is playing. At 100% the feed locks until local midnight.
- State (mix, follows, today's deck, time used) is in the browser's localStorage.

## On your phone (same Wi-Fi)

```bash
node scripts/serve.mjs --lan --port=4174
```

Open `http://<laptop's Wi-Fi address>:4174` in Chrome on the phone (find the address with `ipconfig getifaddr en0`), then Chrome menu → "Add to Home screen". It works while the laptop is awake, running this command, and on the same Wi-Fi. The phone keeps its own timer, votes and saves. Pinning topics is switched off over Wi-Fi, and the share button may not work because the address is not https.

In test mode, Settings → Limits has a slider for the daily limit (5 to 90 minutes) and a "Reset timer" button. With `"testMode": false` both disappear and `allowanceMinutes` in `public/config.json` is the limit.

## Published site

Live at https://tomhill2026.github.io/pit-stop/ from the public repository `TomHill2026/pit-stop`. `.github/workflows/publish.yml` runs every hour (and on every push): it fetches all sources on GitHub's servers and publishes `public/`. `feed.json` is not stored in the repository; each run starts from the feed that is live.

To change the published app, edit files here, then commit and push. `public/taste.json`, `instagram-rules.json` and `fetch.log` are git-ignored and never uploaded; the Insta slider online uses `instaMix` in `public/config.json`. Pinning topics from inside the app does not work on the published site: add the topic line to `sources.json` and push. GitHub pauses the hourly schedule after 60 days without a push.

## Instagram import

```bash
node scripts/import-instagram.mjs "/path/to/instagram-export-folder"
```

Reads an Instagram "Download your information" export (HTML format) and writes `public/taste.json`: totals, category shares and your ten most-liked accounts. Captions and individual posts are not copied. Sorting rules live in `instagram-rules.json`; edit them and re-run. The app shows the result once as a story, then keeps it under Settings → Taste profile.

`public/taste.json` is personal. Delete it before deploying `public/` anywhere public.

## Search and pinned topics

The magnifier opens search. It looks through what is already in `feed.json` and has its own budget (`searchMinutes` in `public/config.json`, 10 by default) inside the daily allowance.

"Pin topic" adds a `"type": "topic"` source to `sources.json` and fetches news on that phrase from a news-search feed (Bing News, falling back to Google News). Pinned topics sit in the "Pinned topics" category, so they have a slider in the mix. Pinning from inside the app needs `scripts/serve.mjs`; on a static host, add the line to `sources.json` by hand:

```json
{"id": "topic-abu-dhabi-grand-prix", "name": "Abu Dhabi Grand Prix", "category": "topics", "type": "topic", "query": "Abu Dhabi Grand Prix"}
```

## Interests

An interest is a phrase saved on the device (Settings → Your topics, or "Add interest" in search). Cards whose title or excerpt contain every word of it move to the front of their source, and that source is four times as likely to be drawn next. Interests only reorder what the sources already bring in; to pull in new stories on a subject, pin it as a topic. Settings → Your topics lists both, with how many cards each has in the feed.

## Mood slider

The slider under the time bar runs from "Wind down" to "Switch on". It scales each category's share by its `energy` score in `public/config.json` (0 = easy watching, 1 = demanding); the middle position leaves your mix exactly as set. Releasing the slider keeps the current card and rebuilds everything after it.

## Insta ↔ Pit Stop slider

The second slider blends two mixes: at "Pit Stop" you get the Daily mix from Settings; at "Insta" you get the category shares of your Instagram likes (`mixFromLikes` in `public/taste.json`); in between is a straight blend. It changes how much of each category you see, drawn from Pit Stop's own sources. It does not pull posts from Instagram. The slider only appears when `taste.json` exists, and the mood slider applies on top.

## Autoplay

Videos start by themselves about half a second after a card settles on screen, and stop when you swipe away. They start muted; the speaker button on the video turns sound on, and that choice is remembered. Podcasts still need a tap. Set `"autoplay": false` in `public/config.json` to go back to tap-to-play.

## Categories

Fourteen categories are defined in `sources.json`. `mypicks` ("My picks") ships empty: add your own feeds to it and give it a share in Settings → Daily mix. Changing the category list means bumping `mixVersion` in `public/config.json`, which resets everyone's mix to `defaultMix`.

Article cards show a "Source document" link when the article itself links to an official site (legislation, courts, central banks, regulators). It is the first such link found, so treat it as a pointer, not a guarantee that it is the document the story is about.
