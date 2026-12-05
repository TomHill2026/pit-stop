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
| `public/config.json` | Starting daily limit (`allowanceMinutes`, 180), default category mix, and `endless` (true = keep scrolling, cards arrive in batches of `deckSize`; false = a fixed deck of `deckSize` cards a day). `"testMode": true` adds a "Reset timer" button in Settings. |
| `scripts/score.mjs` | Optional scorer, run on your own computer: asks Claude how well each new item fits your goals. See "Fit scores". |
| `scripts/learn.mjs` | Optional learner, run on your own computer after the scorer: writes a short private profile of what you actually use. See "Learning what works for you". |
| `scripts/review.mjs` | Optional weekly review, run on your own computer after the scorer. See "Weekly review". |
| `public/feed.json` | Fetcher output. The app reads only this. |
| `public/details.json` | Longer text for the scorer (goal categories only). The app never downloads it. |
| `public/lib.js` | Small pure helpers the app shares with its tests: dealing, the backup format, when a note is due back. |
| `tests/` | Checks run with `node --test`, and by GitHub before every publish. |
| `topics.local.json` | Your search topics. Git-ignored; GitHub gets them from the `PITSTOP_TOPICS` secret. |
| `public/` | The whole app. Deploy this folder as static files. |

## Adding a source

- Article or podcast: `{"id": "...", "name": "...", "category": "...", "type": "article" | "podcast", "url": "<feed url>"}`
- YouTube: `{"id": "...", "name": "...", "category": "...", "type": "youtube", "channelId": "UC...", "shorts": true}`
- Vimeo: `{"id": "...", "name": "...", "category": "...", "type": "vimeo", "url": "https://vimeo.com/channels/staffpicks/videos/rss"}` (a channel's or a person's `/videos/rss` address; the videos play in the card like YouTube ones)
- A Substack or other newsletter is an ordinary `article` source: its feed is the site address followed by `/feed`. Newsletters still on a `something.substack.com` address are refused when GitHub's servers ask for them, so only those on their own domain work on the published site.
- Reddit is not supported: it turns away automated feed readers. The only proper route is Reddit's own API with an app registered on your Reddit account.
  (`shorts` is optional and adds the channel's Shorts as vertical cards.)

## How the limits work

- The deck is built once per day from followed sources, to the category mix, and then frozen. Mix and follow changes rebuild only the cards not yet reached that day; the total never grows. Votes take effect whenever a deck is built.
- Time counts while the app is on screen, or while a podcast is playing. A set from the Flow category playing while the app is in the background does not count. At 100% the feed locks until local midnight.
- Settings → Limits has the daily limit (5 minutes to 4 hours) and "Lower it a little every day": pick 1, 2 or 5 minutes a day and a goal, and the limit drops by that much each midnight until it reaches the goal, with no reminders. Moving the limit slider restarts the plan from the new figure. Once the feed has closed for the day there is no way back into Settings, so the limit cannot be raised to reopen it.
- In Settings a slider moves only when you drag its dot; touching the line scrolls the page.
- State (mix, follows, today's deck, time used) is in the browser's localStorage.

## On your phone (same Wi-Fi)

```bash
node scripts/serve.mjs --lan --port=4174
```

Open `http://<laptop's Wi-Fi address>:4174` in Chrome on the phone (find the address with `ipconfig getifaddr en0`), then Chrome menu → "Add to Home screen". It works while the laptop is awake, running this command, and on the same Wi-Fi. The phone keeps its own timer, votes and saves. Pinning topics is switched off over Wi-Fi, and the share button may not work because the address is not https.

In test mode, Settings → Limits also has a "Reset timer" button.

## Published site

Live at https://tomhill2026.github.io/pit-stop/ from the public repository `TomHill2026/pit-stop`. `.github/workflows/publish.yml` runs every 15 minutes and on every push: it checks the code (`node --check`, `node --test`), fetches all sources on GitHub's servers and publishes `public/`. `feed.json` is not stored in the repository; each run starts from the feed that is live.

**The 15-minute clock.** GitHub's own schedule has never fired for this repository, so `.github/workflows/tick.yml` keeps time instead. Its one job belongs to an environment called `tick` that has a 15-minute wait timer (repository Settings → Environments). The job waits in GitHub's queue for those 15 minutes, using no machine, then starts the next refresh and the next tick. Every publish checks that a tick is waiting and starts one if not, so a broken chain mends itself at the next push or refresh. If the wait timer is ever removed, the tick notices it did not wait and stops, so it cannot spin.

**Preview address.** A branch called `next` is published as well, at https://tomhill2026.github.io/pit-stop/next/, with the same feed. The preview keeps its own saved state on the phone (copied from the real app the first time it opens) and never writes to the backup, so a change can be tried there first: push it to `next`, wait for the next refresh (or run the workflow by hand), look, then merge `next` into `main`.

To change the published app, edit files here, then commit and push. Each publish stamps `index.html` and `version.json` with the commit id; an open app compares the two when it comes back on screen (at most every five minutes) and on refresh, and reloads itself once when a newer version is out. `public/taste.json`, `instagram-rules.json` and `fetch.log` are git-ignored and never uploaded; the Insta slider online uses `instaMix` in `public/config.json`. Pinning topics from inside the app does not work on the published site: add the topic line to `sources.json` and push. GitHub pauses the hourly schedule after 60 days without a push.

## Instagram import

```bash
node scripts/import-instagram.mjs "/path/to/instagram-export-folder"
```

Reads an Instagram "Download your information" export (HTML format) and writes `public/taste.json`: totals, category shares and your ten most-liked accounts. Captions and individual posts are not copied. Sorting rules live in `instagram-rules.json`; edit them and re-run. The app shows the result once as a story, then keeps it under Settings → Taste profile.

`public/taste.json` is personal. Delete it before deploying `public/` anywhere public.

## Search and your topics

Search (in the menu, bottom right) opens search. It looks through what is already in `feed.json` and has its own budget (`searchMinutes` in `public/config.json`, 10 by default) inside the daily allowance.

Any search has one button: **Add** (or **Remove**). Settings → Your topics lists everything added, with how many cards each has in the feed, and has its own Add box.

- Adding saves the phrase on the device. Cards whose title or excerpt contain every word of it move to the front of their source, and that source is four times as likely to be drawn next.
- A topic source pulls news on its phrase from a news-search feed (Bing News, falling back to Google News) with every fetch. Topics say a lot about what you are working on, so they are not in `sources.json`: they live in `topics.local.json` (git-ignored), one per line in the shape below. On the laptop (`scripts/serve.mjs`), adding from search writes to that file. To make the published feed follow, send the file to GitHub as a secret:

```bash
gh secret set PITSTOP_TOPICS --repo TomHill2026/pit-stop < topics.local.json
```

  The phrases are then out of the repository, but not hidden: the published `feed.json` still names each topic, because the app shows it on the card. (They are also still in the repository's history from before the move.)

```json
{"id": "topic-functional-mobility", "name": "Functional mobility", "category": "topics", "type": "topic", "query": "functional mobility"}
```

### Videos for your topics (optional)

With a YouTube Data API key, every topic also brings in the most-watched recent videos on its phrase, from any channel, not only the ones in `sources.json`. A video has to be at least three minutes long, have 1,000 views or more, be under 45 days old, be in English where YouTube says what language it is in, and mention most of the phrase's words in its title, description or tags; the six most-watched per topic are kept. After changing these rules, raise `YT_RULES` so every topic is searched afresh. Each topic is searched at most every 12 hours, which for 14 topics uses under a third of YouTube's free daily allowance.

1. In the Google Cloud project: APIs & Services → Credentials → Create credentials → **API key**. Edit the key and under API restrictions choose **YouTube Data API v3** only.
2. On GitHub: the repository → Settings → Secrets and variables → Actions → New repository secret. Name it `YOUTUBE_API_KEY` and paste the key as the value.

The key is a secret: it goes only in that GitHub box, never in a file here. Without it this step is skipped. On the laptop, run the fetcher with `YOUTUBE_API_KEY=... node scripts/fetch.mjs`. The numbers (`YT_MIN_VIEWS`, `YT_MIN_SECONDS`, `YT_KEEP`, `YT_EVERY_HOURS`) are at the top of that section in `scripts/fetch.mjs`.

## New you: the profile

Settings → New you has three steps:

1. **Copy the interview.** Copies a prompt (the text in `public/new-you-prompt.md`, with this app's category list filled in). Paste it into a new Claude chat. Claude interviews you about where you are going, where you are and the gaps, estimates your "old you" from an Instagram export or your description, and ends with one block of code.
2. **Paste the code and tap Apply.** This sets the Daily mix (new you), the Old you end of the slider, your topics, and the short "focus" list shown in Settings. It is stored on the device only.
3. **Review every few weeks.** Copies your votes, saves, topics and slider positions. Paste that into the same Claude chat and it gives you an updated code block.

The code looks like this:

```json
{
  "pitstop": 1,
  "newYou": { "mix": { "business": 20, "selfreliance": 15 }, "topics": ["off-grid solar"], "focus": ["Learn to sell"] },
  "oldYou": { "mix": { "comedy": 30, "motorsport": 25 } }
}
```

## Making your own copy

1. On GitHub, fork this repository (it must stay public on a free account).
2. In your fork: Settings → Pages → Source: **GitHub Actions**. Then Actions → enable workflows → run "Refresh feed and publish".
3. Your app is at `https://<your-username>.github.io/pit-stop/`. Open it on your phone and add it to the home screen.
4. Do the New you interview and paste the code into the app.
5. To have news pulled in on your own topics, edit `profile.json` at the top of the repository and replace the `topics` list with the phrases from your code. Keep private details out of it: the file is public.

`sources.json` is the shared library of feeds; edit it to add or remove sources. `public/config.json` holds the default mix and limits for anyone who has not pasted a profile.

## Feed order

Settings → Feed order is a five-step slider from Most relevant to Most recent. At relevant, cards matching your topics and sources you have upvoted come first whatever their age (up to the fetcher's 45-day window). At recent, a card loses half its pull every two days and topics barely matter. The middle is the default. The refresh button, or pulling down on the first card, reloads `feed.json` (whatever the last fetch brought in) and deals a new set of cards.

## Mood slider

The time left is written small at the top left, under a hairline that fills as the day's time is used; the line thickens through the second half and turns from white to orange, then takes over the screen in red for the last two minutes. The one button at the top right opens a sheet: the time left, Search, Saved, New cards, Settings, and two sliders. The first slider runs from "Wind down" to "Switch on". It scales each category's share by its `energy` score in `public/config.json` (0 = easy watching, 1 = demanding); the middle position leaves your mix exactly as set. Releasing the slider keeps the current card and rebuilds everything after it.

## Old you ↔ New you slider

The second slider blends two mixes: at "New you" you get the Daily mix from Settings; at "Old you" you get the category shares of your Instagram likes (`mixFromLikes` in `public/taste.json`); in between is a straight blend. It changes how much of each category you see, drawn from Pit Stop's own sources. It does not pull posts from Instagram. The slider only appears when `taste.json` exists, and the mood slider applies on top.

## Autoplay and sound

Videos start by themselves about half a second after a card settles on screen, and stop when you swipe away. Sound is off every time the app opens. Tap a video near its edges to turn sound on; it stays on for the rest of that visit, and another tap there mutes it again. Tap the middle of a video to pause it, and tap anywhere on it to carry on. Press and hold a video to pause it until you let go. A web page cannot read the phone's silent switch or volume buttons, so those do not change anything. The in-card player has no scrubber; the arrow at the foot of the button rail opens the full player. The player is cropped a little above and below so YouTube's title bar and buttons stay out of view and only the picture shows; the title is on the card underneath. Every card is laid out the same way: the picture or video, the words at the bottom left (source, category, title, and the "Why" line when it has one) and the buttons in a rail down the right (a ring showing the fit score out of ten, coloured red, yellow or green, vote, note, save, share, open). Shorts fill the whole card. A full-length video, an article's picture or a podcast's cover sits edge to edge over a blurred, darkened copy of itself, so there is no empty black band. Tap the words to open the rest (description, takeaways, Following); tap again to fold them away. An article with no picture puts its headline in the middle. Podcasts still need a tap. With `"youtubeAccount": true` in `public/config.json` videos play through youtube.com, so someone signed in to YouTube in the same browser gets their Premium benefits and the watch is added to their YouTube history; set it to `false` for the no-cookie player. Set `"autoplay": false` in `public/config.json` to go back to tap-to-play.

## YouTube likes

With a Google client ID in `public/config.json` (`googleClientId`), Settings → YouTube has a Connect button. Once connected, upvoting a video card likes that video on your YouTube account, and taking the upvote off removes the like. Videos you had already upvoted are sent when you connect. Downvotes, articles and podcasts are not sent anywhere.

Google's sign-in lasts about an hour and is kept in memory only. Pit Stop renews it by itself, with no window, each time the app opens and shortly before it runs out. That works for as long as you stay signed in to Google in the same browser and the browser lets Google's cookies through inside the app (Chrome's default). When it cannot, your next upvote on a video opens a Google window for a moment instead, and Settings says why. If that window is closed or there is no connection, the vote is kept and the like waits (Settings shows how many are waiting, with a Send now button). Disconnect withdraws the permission.

Watch history is separate and needs no setup beyond being signed in to youtube.com in the same browser: with `"youtubeAccount": true` the videos play through YouTube's own player, which records the watch the way any embedded video does. YouTube has no way for an app to add to watch history directly.

To get a client ID (free, about ten minutes, once):

1. Go to https://console.cloud.google.com, create a project, and under APIs & Services → Library enable **YouTube Data API v3**.
2. APIs & Services → OAuth consent screen (Google Auth Platform): audience **External**, leave it in **Testing**, and add your own Google address as a test user.
3. Clients → Create client → **Web application**. Under Authorised JavaScript origins add `https://<your-username>.github.io` (and `http://localhost:4173` to use it on the laptop). Under Authorised redirect URIs add `https://<your-username>.github.io/pit-stop/auth.html`; this is what lets the sign-in renew itself.
4. Copy the client ID (it ends `.apps.googleusercontent.com`) into `googleClientId` and push. It is an identifier, not a secret; never put the client *secret* in this repository.

Things to expect: Google shows an "app isn't verified" screen the first time (Advanced → continue), and the permission it asks for is the broad "manage your YouTube account", because YouTube has no narrower one for likes. Pit Stop only ever calls the like endpoint. While the project is in Testing, Google withdraws the approval after seven days and you approve again, and anyone else using your copy must be added as a test user. To stop the weekly approval, set the project to **In production** (Audience → Publish app) without submitting it for verification: the "isn't verified" screen stays, the seven-day limit goes. A friend with their own fork makes their own client ID. The free daily quota covers about 200 likes.

## If the limit slider slips

Pulling the daily limit below what you have already used today does not lock the app on the spot: today keeps 5 minutes (or whatever was left, if that was less) and the new limit starts in full tomorrow. To hand a locked day some time back, set `"timerLeft": { "id": 2, "minutes": 10 }` in `public/config.json` with an id that has not been used before: the next time the app opens, today has at least that many minutes left. It works once per id.

## Clips, and the last two minutes

At 25%, 50%, 75%, 90% and 95% of the day's limit, Clips (a paperclip in a fedora, with more clips than you have excuses) comes up from the bottom right and says how much time has gone. Each mark shows once a day. Tap him and he goes; otherwise he leaves after nine seconds. `"mascot": false` in `public/config.json` turns him off. In the last two minutes the bar turns red and grows down the screen until it covers everything.

## Keeping the feed sharp

**Fit scores, and why.** `scripts/score.mjs` reads the published feed and asks Claude to rate each new item from 0 to 10 against your goals. A rating of 5 or more comes with one line on what you would get from it, shown on the card after "Why". It uses the Claude Code sign-in on your computer (`claude -p`, the small Haiku model, every tool switched off), so there is no API key and no extra bill. Your goals are read from `focus.json` next to the script, or from `my-profile.json`, plus what you set under "This month" in the app if the phone backs up (see "Backup"); they stay private. Every item also gets two to four tags: the kind of piece (how-to, interview, news and so on), then what it is about. The ratings, reasons and takeaways are kept in `scores.json` in your private backup repository. They are also put on a public branch called `scores`, where the fetcher copies them onto the items (cleaned again: one line, no links), but only until the phone has shown it can read the private copy: see "Learning what works for you". The tags describe public items and say nothing about you, so they stay on the public branch. Cards rated 0 or 1 are left out; the rest are drawn more or less often by their rating. Only the "New you" categories are scored. `node scripts/score.mjs --dry` rates a small sample and prints it.

**Takeaways.** For items rated 6 or more, the scorer also writes up to three takeaways, shown when you open the card under "From its description". They are drawn from the item's own description or article text (`public/details.json`), not from the video: YouTube does not let anyone but a video's owner download its captions, so there is no transcript to read. Where a description is only promotion and links, no takeaways are written.

**Video first.** Videos and Shorts are dealt first in every category. An article or podcast only comes up alongside them when its fit score is 7 or more; the rest wait until a category has no video left to show, so a category that is mostly reading (The world, for example) never goes empty. Change the bar with `"videoFirst"` in `public/config.json` (0 switches it off).

**It learns from what you do.** Besides your votes, a source gains a little when you save a card, open its link, or stay on it for more than 20 seconds, and loses a little when you swipe past in under 2.5 seconds. The effect is small, capped, and fades by 3% a day, so a few days of different behaviour changes it.

**Hide a channel.** A video found by a topic search has "Hide everything from <channel>" under it. Hidden channels are listed in Settings under "Hidden channels" with "Show again".

**New first.** When you come back after more than half an hour away, cards published since your last visit come first and are marked "New".

**One story, one card.** When several outlets run the same story within three days (their headlines share most of their words), you get one card, with "Also covered by …" under it. If you do not follow the outlet that holds the card, the next outlet's version is shown instead.

**Courses.** Settings > Courses: paste a YouTube playlist link (needs the YouTube connection). The playlist is taken in order, one lesson a day as the second card of the day, with a "Lesson done" button. Time on a lesson is listed apart from the feed in "Your week".

**"Do" cards.** About one card in fifteen is not something to watch: it names a small action (move, sit still, send the message you are putting off) or one of your focus areas, with a timer of 2 to 20 minutes. While the timer runs your daily limit stands still. Change how often with `"doEvery"` in `public/config.json` (0 turns them off).

**Worth dropping, worth adding.** Settings → Sources lists followed sources that are not earning their place (an average fit under 2.6 over eight or more scored items, or you keep flicking past them), each with Unfollow. When the weekly review finds a channel your topics keep turning up that scores 6 or more on average, it is listed under "Worth adding"; tapping Add asks your computer to put it in `sources.json` at its next run. Only a channel the feed itself found can be added, under the name the feed has for it.

## Learning what works for you

Three things teach the feed, and all of what they learn stays on the phone, on your computer and in the private backup repository.

**On the phone, at once.** Every scored card carries its tags (open a card to see them). A vote, a save, a note, opening the piece in full, and above all answering "Done it" on a note, each move the weight of those tags; flicking past in under three seconds moves them down a little. Using counts far more than watching: "Done it" is worth 2, a note 1.5, an upvote 1, a save 0.75, opening it 0.5, watching it through 0.3, a quick skip -0.15, a downvote -1. After a deliberate signal the cards you have not reached yet reorder there and then, and every later deal draws liked subjects up to four times as often and disliked ones four times less. The weights fade by 1.5% a day and are capped, and about one card in ten ignores them and picks a subject the phone knows nothing about yet (`"explore"` in `public/config.json`, default 0.1; 0 switches it off), so the feed cannot close in on itself. Settings, "What it has learned", shows the tags, lets you remove any of them, and has "Forget all of it".

**In your own words.** In the same place, "Tell Pit Stop" takes up to ten plain lines such as "Less crypto, more hands-on joinery". With Backup on, the scorer reads them at its next run and moves ratings by up to 3 points to match.

**From what you use.** `scripts/learn.mjs` runs after the scorer. Once there are about eight votes, notes or saves in the backup, and then weekly (or after two days when a lot has happened), it has Claude read what you acted on, wrote, voted for, saved, watched through and flicked past, and write a short profile: subjects you lean toward, subjects you lean away from, kinds of piece that work. It is told to describe content only. The profile is kept as `profile.json` in the private repository, shown under Settings, and the scorer lets it move ratings by up to 2 points. Your own words outrank it. `node scripts/learn.mjs --dry` prints the evidence and the profile without saving.

**What is public and what is not.** The published feed is public. Until the phone reads the private copy, the ratings, "Why" lines and takeaways are in it, made from your goals alone. The first time the phone reads `scores.json` from the private repository with its backup key, it notes the time in its backup. The next scorer run sees that, moves the ratings to the private copy only, and deletes the public `scores` branch and starts it again with the tags alone; from the run after that it also uses your rules and the learned profile. Once private, the ratings never go back to the public branch by themselves, and a rating shaped by your rules or profile is never published. From then on fit scores on the phone need the backup key; without it cards still show, unrated. Older copies of the public ratings can linger for a while in GitHub's own caches and in past workflow runs. Everything sent to Claude for scoring and learning goes through the Claude Code sign-in on your computer.

## From watching to doing

**Notes.** The pencil on any card opens one line: what will you use from this? After a card with a fit of 6 or more has held you for 20 seconds, Pit Stop offers the same (at most every four minutes; change the bar with `"noteAt"`).

**Recall.** Each note comes back as a card a day, a week and a month after you wrote it, asking whether you have used it: Done it, Not yet, or Drop it. Up to two come back in any new set of cards. Settings → Progress lists every note.

**Apply.** Half of the "do" cards are apply cards: when one comes up it ties itself to the best thing you properly watched in the last 45 minutes (fit 5 or more, `"applyAt"`) and asks for a few minutes using it. The other "do" cards ask for ten minutes on what you set under "This month".

**This month.** Settings → You: under each goal, the one project or question you are on this month. Goals can be added and removed there. A month after you last saved, a check-in card asks you to set them again. With backup on, the scorer rates new items against them too.

**The scoreboard.** Settings → Progress → Your week leads with time spent doing ("do" timers) against time spent watching, and what got finished: actions, notes, lessons. Below it, where the watching went against the mix you set.

**Weekly review.** `scripts/review.mjs` runs on your computer after the scorer. Once a week it reads the phone's backup, has Claude compare the week with your goals, and leaves a short review in the private repository: what happened, one change to the mix (five or ten points from one category to another), and one thing to try. The phone shows it as the first card and under Settings → Progress; the change is only made if you tap "Apply the change". `node scripts/review.mjs --dry` prints what it would write; `--force` writes one now.

## Backup

Settings → Backup and accounts. The phone keeps a private copy of its saved state (votes, notes, goals, settings, what you have already been shown) in a private GitHub repository of yours, named in `"sync"` in `public/config.json`. It needs a fine-grained access token that can read and write the contents of that one repository and nothing else; the screen lists the steps. The token stays on the phone, apart from everything else, and is never part of the backup. The app backs up by itself a few times a day while in use, and after notes and goals change. "Restore" replaces what is on the phone with the backup; time already used today is kept, so a restore is not a fresh allowance. On a new phone, pasting the token finds the existing backup and offers to restore it.

## Look

One font is shipped with the app (`public/inter-latin.woff2`, Inter, SIL Open Font License) so it looks the same on every phone. Text comes in five sizes plus one for big numbers, all set at the top of `public/styles.css` (`--fs-1` to `--fs-5`, `--fs-d`). Orange is the only accent colour; red is kept for time running out. The fit ring is the one exception: red for a score up to 3 (not really a fit), yellow for 4 to 6, green for 7 and over. Pictures fade in, sheets slide, buttons give under the thumb, and a vote, save, note or follow gives a short vibration on phones that allow it. Cards are no longer numbered.

## Settings

Six groups, folded until tapped: You (this month's goals, the profile), Progress (the week, the review, notes), Feed (order, mix, topics, courses, hidden channels), Sources, Backup and accounts, Limits.

## Categories

Fourteen categories are defined in `sources.json`:

| id | What it holds |
| --- | --- |
| `clients` | Selling, pricing, negotiation, consulting, and the events and sponsorship trade |
| `owner` | Company structure, investing, hiring, how businesses are built |
| `bodymind` | Mobility and back strength, meditation, sleep, focus |
| `hands` | Wood, metal, pottery, drawing, instruments, music production |
| `fuel` | Underdogs, builders, smart people doing hard things |
| `world` | A short list of geopolitics, rights, money and investigations sources, plus topics on where to live and earn |
| `worldmore` | The rest of the news sources; 0% by default |
| `selfreliance` | Growing food, off-grid, homesteading |
| `flow` | DJ sets to work to, and the DJs and festivals you follow. Part of the Old you mix. |
| `comedy`, `motorsport`, `sport` | Fun |
| `topics` | News pulled in on phrases you add |
| `mypicks` | Empty: add your own feeds |

A topic source can sit in any category: give its line in `sources.json` the category it belongs to. Changing the category list means bumping `mixVersion` in `public/config.json`, which resets everyone's mix to `defaultMix`; the app maps the older ids (`business`, `finance`, `news` and so on) to the new ones.

Article cards show a "Source document" link when the article itself links to an official site (legislation, courts, central banks, regulators). It is the first such link found, so treat it as a pointer, not a guarantee that it is the document the story is about.
