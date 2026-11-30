# StockBol

Voice stock list and ordering for small shops, restaurants and clinics. Built for the India Runs on Voice hackathon (Small Business track).

Staff speak Hindi, English or Hinglish. StockBol keeps the list, matches each item to your supplier, and prepares each supplier's order in their language (Hindi, Marathi or English). You send it with one tap: WhatsApp opens with the message typed, or the supplier's website opens with the order copied. Orders list items and quantities only. Rates and payment stay between you and the supplier, outside the app.

## Run with Docker

```bash
docker compose up
```

Open <http://localhost:3000>. After changing code, use `docker compose up --build`.

No keys are needed to start, and every environment variable is optional. To turn features on, `cp .env.example .env` and replace the placeholders for the keys you have:

| Variable | Turns on | Without it |
|---|---|---|
| `ANTHROPIC_API_KEY` | Understanding free speech, follow-up questions, reading websites | A basic on-device parser |
| `ELEVENLABS_API_KEY` | Spoken replies | Replies as text |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `APP_SECRET` | Phone and PIN login across devices | Data stays in the browser |
| `DEMO_SUPPLIER_NUMBER` | A WhatsApp number for the sample suppliers | You choose the contact in WhatsApp |

The app shows "key not set" when a feature needs a missing key. `ANTHROPIC_MODEL`, `ELEVENLABS_VOICE_ID` and `ELEVENLABS_MODEL` override defaults. WhatsApp sending itself needs no key.

## Run it locally

Needs Node 20.12 or later. There is no build step and nothing to install.

```bash
cp .env.example .env     # fill in the keys you have
node dev-server.js       # http://localhost:3000
```

Without `ANTHROPIC_API_KEY`, the app uses its on-device parser, which handles the known items and common phrasings.

## First open

1. Enter your name and business name, and choose Restaurant, Clinic or Shop, then what kind.
2. Add suppliers. For each: a name, a WhatsApp number or a website, and the language for messages.
3. Say what the supplier sells, for example "saari sabzi aur fruits" or "atta, surf excel packet". A whole category (vegetables, fruits, dairy, grocery, medicines) covers every item in it; the app never asks you to list them. For a website supplier, **Website se padho** reads items from the site. Check the rows and save.

Everything is saved in this browser, so the next open goes straight to the voice screen. The profile button on the signboard has mode, language, history and profile editing.

## Login across devices (Supabase)

With a login, the same phone number and 6-digit PIN open the account on any device, and changes sync both ways. Without it, everything stays in one browser.

Set it up once:

1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, paste all of [supabase/schema.sql](supabase/schema.sql) and press **Run**.
3. Put the **Project URL** in `SUPABASE_URL` and a **secret key** (Project Settings, API Keys) in `SUPABASE_SECRET_KEY`. Set `APP_SECRET` to any long random text.
4. For the live site, add the same three with `vercel env add`, then run `vercel --prod`.

How it behaves:

- **Create a login** at the end of setup, or later from the profile button. **Phone number se login** is on the first screen.
- A device stays logged in for 180 days. Changes upload within a second or so; other devices pick them up when reopened, or within 15 seconds while open. Offline changes upload later.
- If two devices edit the same list entry before syncing, one edit wins. Different entries are both kept.
- **Log out** removes the account from that device; it stays on the server. **Account delete karo** removes it everywhere.
- PINs are stored hashed. Five wrong tries lock the number for 15 minutes.
- The phone number is not verified by SMS, so whoever registers a number first holds it, and a forgotten PIN cannot be reset from the app (delete the row in Supabase).
- Supabase may pause a free project that is left unused; resume it in the dashboard before a demo.

## Accounts

One phone can hold several accounts, each with its own business, suppliers, list, orders and history. **Log out** goes to the account list and keeps everything; tap an account to open it, or **Naya account** for a new one. **Account delete karo** erases only that account. Accounts without a login have no password and live only on that device, so anyone holding it can open them.

## Language

Choose Hinglish, English, Hindi or Marathi on the first screen or from the profile button. Screens, replies and the ElevenLabs voice use it, whatever language you speak in. Orders to a supplier use that supplier's own message language. In Marathi, "हो" confirms an order as "haan" does.

**Sample data se dekho** on the first screen skips setup with a demo restaurant and eight made-up suppliers.

Each item goes to the supplier you added it under, so the app never asks which one. A supplier who named the item comes before one who covers its category. If two suppliers have the same item, the one you added first is used; say the other's name ("tamatar Sharma se") to switch.

## Screens

- **Stock** (home) lists what has to be ordered. Hold the big mic to speak, or tap it to open the listening screen.
- **Listening** shows what you said and what was understood. Say several items in one sentence: complete ones are saved at once, missing quantities are marked "qty baaki", and ordering is asked about once. **Phir se** takes the last sentence back. "Padh ke sunao" reads the list back; "jo bola wo karo" saves what was heard without more questions.
- **Orders** shows one block per supplier with the message preview. Tapping **WhatsApp pe bhejo** there, or saying "haan" when asked, is the only way an order is made.

Real-model check of the long-sentence cases (costs a few API calls): `node test/live-parse.js`.

## Speaking to it

On the phone, set [Wispr Flow](https://wisprflow.ai) up as your keyboard. Open the listening screen, tap the text box, tap Wispr's mic and speak. When the text has stopped changing for 1.5 seconds, it submits by itself.

No Wispr? Hold **Dabaake bolo**, which uses the browser's speech recognition (`hi-IN`). It needs HTTPS (or localhost) and a browser that supports it, such as Chrome.

Replies are read aloud by [ElevenLabs](https://elevenlabs.io) through `/api/speak`. It is the only voice: without `ELEVENLABS_API_KEY`, or if a request fails, replies are shown as text. Replies are cut off after 1,500 characters.

## Chat and follow-ups

The listening screen keeps the conversation, saved per account (the last 50 exchanges). The model receives the last eight, plus the list, recent orders and suppliers, so follow-ups work:

- "paneer 2 kg add karo", then "aur ek kilo"
- "paneer kaun deta hai?", "kal kya order kiya tha?"

A question never changes anything. If an order is waiting for "haan", the app answers and then asks again. An unanswered question survives a page reload for ten minutes. **Nayi chat** clears the conversation but not the list or orders. Follow-ups and questions need `ANTHROPIC_API_KEY`.

## Demo script (under 60 seconds)

Use a fresh account with the language set to Hinglish: profile button, **Log out**, then **Sample data se dekho**.

| Say | StockBol says |
|---|---|
| "Add 5 kg tomato by Friday" | Tamatar 5 kg, Friday tak. Add ho gaya. |
| "Paneer khatam ho raha hai" | Kitna chahiye? |
| "2 kg" | Paneer 2 kg add ho gaya. |
| "Ab list order karo" | Tamatar from Fresh Mandi, paneer from Gupta Dairy. Order karun? |
| "Haan" | 2 order taiyaar. Button dabakar WhatsApp se bhejiye. |
| Tap each WhatsApp button | WhatsApp opens with the order; press send |
| "Clinic mode" | Clinic mode on. |
| "Paracetamol 500 mg, 10 strips add karo" | Paracetamol 500 mg, 10 strips. Sahi hai? |
| "Haan" | Paracetamol 500 mg, 10 strips add ho gaya. |

Also try: "Kya kam hai?", "Tomato abhi chahiye", "Tamatar Sharma se", "Tomato aa gaya", "Orders dikhao", "Suppliers dikhao".

## Tracking and deleting

- **Orders** shows each ordered item with **Aa gaya**. Tick items off as they arrive; the card shows how many have come, then Received.
- Say "tamatar aa gaya" to mark every pending delivery of that item.
- **Delete** removes a list item or a whole order, after asking. Deleting a sent order also takes its undelivered items off the list. It does not cancel the WhatsApp message already sent.
- By voice: "tamatar hata do" deletes it from the list.

## Environment variables

| Variable | Needed for | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | `/api/parse`, `/api/items` | From the Anthropic Console |
| `ANTHROPIC_MODEL` | optional | Default `claude-haiku-5-5` |
| `ELEVENLABS_API_KEY` | `/api/speak` | From ElevenLabs, with Text to Speech access |
| `ELEVENLABS_VOICE_ID` | optional | Default `JBFqnCBsd6RMkjVDRZzb`. Pick a voice that sounds right in Hindi |
| `ELEVENLABS_MODEL` | optional | Default `eleven_v4_turbo` (low latency, Hindi and Marathi) |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `APP_SECRET` | `/api/account` | Login across devices. Keep the last two private |
| `DEMO_SUPPLIER_NUMBER` | sample suppliers | With country code, e.g. `+9198XXXXXXXX`. WhatsApp opens to it for suppliers that have no number of their own |

## Sending orders

Nothing is sent automatically, and no messaging service or paid account is needed.

1. Say the order, then "haan". The order is saved as waiting.
2. Tap **WhatsApp se bhejo** (on the listening screen or in Orders). WhatsApp opens to the supplier's number with the message typed.
3. Press send in WhatsApp.

Tapping the button marks the order Sent. The app cannot tell whether you pressed send.

## Website suppliers

- **Reading items:** `/api/items` fetches the page on the server and the model picks out item names and units. Prices are ignored. It reads one page, as plain HTML. Sites that build their lists with JavaScript, need a login or block automated requests will show nothing; say the items instead. Always check the rows.
- **Ordering:** nothing is sent automatically. After "haan", tap **Website kholo**: the order text is copied, the site opens, and the order is marked sent. The app cannot tell whether you placed it.
- **Safety:** only public `http`/`https` addresses on the standard ports are fetched, including after redirects.

## Deploy to Vercel

```bash
npm i -g vercel                 # if you don't have it
vercel                          # first deploy, creates the project (preview)
vercel env add ANTHROPIC_API_KEY
vercel env add ELEVENLABS_API_KEY
vercel env add DEMO_SUPPLIER_NUMBER
vercel --prod                   # redeploy so the variables apply
```

After deploying, check the real services: say a sentence the on-device parser would struggle with ("bhaiya thoda sa aloo mangwa lo, paanch kilo"), then run the demo and check that each button opens WhatsApp with the order typed.

All five API routes are open to anyone who has the URL, with no rate limit. `/api/demo` shows the demo number to anyone who asks, `/api/items` only reads public web pages, and the other routes can spend your credits. Set spend limits, and remove the keys after the hackathon.

## How it works

- `app.js` owns the conversation: what is being asked, what may be saved, and when to send.
- `setup.js` is the first-run setup and the supplier form.
- `i18n.js` holds the screen text in four languages; spoken replies are in `app.js`.
- Supplier items that are not in `data/catalog.json` are added to your own item list, so you can say them by name.
- Short replies (haan, nahi, quantities, tab and mode switches) are decided on the device by `nlu.js`.
- Everything else goes to `/api/parse`, which gets today's date, the list and the last item mentioned, and returns structured JSON.
- Reply sentences come from the app, not the model. The model's own words are used only to ask a question when it is unsure.
- Only a plain "haan" or "yes" ("हो" in Marathi) typed or spoken as the whole reply confirms an order. A model result never does.
- The profile, suppliers, list, orders, history and chat live in `localStorage`. With a login, `sync.js` also keeps them in Supabase, through `/api/account`.
- Colours and type are the tokens at the top of `styles.css`.

## Tests

```bash
npm test
```

`test/api.test.js` checks the functions and item parsing with Anthropic, ElevenLabs and websites replaced by stand-ins. `test/demo.spec.py` runs the app in a mobile-sized Chromium (needs `pip install playwright` and `playwright install chromium`).

## Limits

- No rates, totals or payments: the app only sends what you need and how much of it.
- The on-device parser knows the items in `data/catalog.json` and those you add through suppliers. It reads simple item lists; long or unusual ones work better with the model.
