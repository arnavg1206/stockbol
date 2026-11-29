# StockBol

Voice-only stock list and ordering for small restaurants and clinics. Built for the India Runs on Voice hackathon (Small Business track).

Kitchen and clinic staff speak Hindi, English or Hinglish. StockBol keeps the list, finds the cheapest supplier, takes a mock UPI or udhaar payment, and sends each supplier a WhatsApp order in their language (Hindi, Marathi or English).

## Run it locally

Needs Node 20.12 or later. There is no build step and nothing to install.

```bash
cp .env.example .env     # fill in keys, or set SEND_MOCK=1
node dev-server.js       # http://localhost:3000
```

Without `ANTHROPIC_API_KEY`, the app uses its on-device parser, which handles the known items and common phrasings. With `SEND_MOCK=1`, orders are marked sent without calling Twilio.

## Speaking to it

On the phone, set [Wispr Flow](https://wisprflow.ai) up as your keyboard. Open the **Bolo** tab, tap the big box, tap Wispr's mic and speak. When the text has stopped changing for 1.5 seconds, it submits by itself.

No Wispr? Tap **Browser mic**, which uses the browser's speech recognition (`hi-IN`). It needs HTTPS (or localhost) and a browser that supports it, such as Chrome.

Replies are read aloud if the device has a Hindi voice (an English one for English replies). Otherwise they are shown as text only.

## Demo script (under 60 seconds)

Use **History → Reset demo** first.

| Say | StockBol says |
|---|---|
| "Add 5 kg tomato by Friday" | Tamatar 5 kg, Friday tak. Add ho gaya. |
| "Paneer khatam ho raha hai" | Kitna chahiye? |
| "2 kg" | Paneer 2 kg add ho gaya. |
| "Ab list order karo" | Items, suppliers, Kul 785. UPI ya udhaar? |
| "UPI" | Order karun? |
| "Haan" | 2 order bhej diye. |
| "Clinic mode" | Clinic mode on. |
| "Paracetamol 500 mg, 10 strips add karo" | Paracetamol 500 mg, 10 strips. Sahi hai? |
| "Haan" | Paracetamol 500 mg, 10 strips add ho gaya. |

Also try: "Kya kam hai?", "Tomato abhi chahiye" then "sabse sasta" or "doosra wala", "Tamatar Sharma se", "Tomato aa gaya", "Orders dikhao".

## Environment variables

| Variable | Needed for | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | `/api/parse` | From the Anthropic Console |
| `ANTHROPIC_MODEL` | optional | Default `claude-haiku-5-5` |
| `TWILIO_ACCOUNT_SID` | `/api/send` | Twilio Console home page |
| `TWILIO_AUTH_TOKEN` | `/api/send` | Twilio Console home page |
| `TWILIO_WHATSAPP_FROM` | optional | Default `whatsapp:+14155238886` (sandbox) |
| `DEMO_SUPPLIER_NUMBER` | `/api/send` | With country code, e.g. `+9198XXXXXXXX`. Every supplier's messages go here |
| `SEND_MOCK` | testing only | `1` pretends to send, `fail` forces an error. Leave unset in production |

## Twilio WhatsApp sandbox

1. Create a Twilio account.
2. In the Console, open **Messaging → Try it out → Send a WhatsApp message**.
3. From the demo supplier phone, send `join <your-code>` on WhatsApp to the sandbox number shown (usually +1 415 523 8886).
4. Wait for the confirmation reply, then put that phone's number in `DEMO_SUPPLIER_NUMBER`.

The sandbox only allows free-form messages for 24 hours after the phone last messaged it. **Before a demo, send any message from the demo phone to the sandbox.** If you have been inactive for a few days you may need to send the join code again.

If a send fails, the app shows "Message nahi gaya" and a `wa.me` button that opens WhatsApp with the order typed out.

## Deploy to Vercel

```bash
npm i -g vercel                 # if you don't have it
vercel                          # first deploy, creates the project (preview)
vercel env add ANTHROPIC_API_KEY
vercel env add TWILIO_ACCOUNT_SID
vercel env add TWILIO_AUTH_TOKEN
vercel env add DEMO_SUPPLIER_NUMBER
vercel --prod                   # redeploy so the variables apply
```

After deploying, check the real services: say a sentence the on-device parser would struggle with ("bhaiya thoda sa aloo mangwa lo, paanch kilo"), then run the demo and confirm two WhatsApps arrive.

Both API routes are open to anyone who has the URL, with no rate limit. `/api/send` can only message the demo number, but both spend your credits. Set spend limits, and remove the keys after the hackathon.

## How it works

- `app.js` owns the conversation: what is being asked, what may be saved, and when to send.
- Short replies (haan, nahi, UPI, "doosra wala", quantities, tab and mode switches) are decided on the device by `nlu.js`.
- Everything else goes to `/api/parse`, which gets today's date, the list and the last item mentioned, and returns structured JSON.
- Reply sentences and all totals come from the app, not the model. The model's own words are used only to ask a question when it is unsure.
- Only a plain "haan" or "yes" typed or spoken as the whole reply sends an order. A model result never does.
- The list, orders, history and credit ledger live in `localStorage`.

## Tests

```bash
npm test
```

`test/api.test.js` checks both functions with Anthropic and Twilio replaced by stand-ins. `test/demo.spec.py` runs the app in a mobile-sized Chromium (needs `pip install playwright` and `playwright install chromium`).

## Limits

- Payments and suppliers are mock data. The UPI QR is for show; do not scan it to pay.
- The on-device parser only knows the items in `data/catalog.json`.
- QR codes use [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase (MIT), in `vendor/`.
