# StockBol design (new UI)

From the design handoff (`Main.dc.html`, `Listening.dc.html`, `Order.dc.html`). Mobile first, 390px. Hinglish copy, voice first.

## Tokens
| Token | Value |
|---|---|
| Background | `#FFFFFF` |
| Ink (text, dark buttons) | `#111111` |
| Muted text | `#5C5850`, on dark `#BDB8AE` |
| Surface (cards) | `#F6F5F2` |
| Border | `#E4E1DA`, divider `#ECEAE4` |
| Accent (mic, primary action) | `#F5B700`, soft `#FFF1CC` |
| Urgent tag | `#FFE3D6` with `#9A3412` |
| Soon tag | `#FFF1CC` with `#5A4300` |
| Dark screen | `#111111`, raised `#262626` |

Fonts: Bricolage Grotesque 600/800 for headings and numbers, Mukta 400–700 for body. Cards 16–18px radius, buttons and pills fully round, touch targets at least 44px, 2px stroke icons, no emoji.

## Screens
- **Home (nav "Stock"):** wordmark, language pill, profile button; business and weekday; headline "N cheezein order karni hain"; pills Baaki / Ordered / Sab; item cards (bilingual name, "5 kg chahiye", tag from the needed-by date or "qty baaki"; tap for Delete and Aa gaya); hint and 96px mic "Dabaake bolo".
- **Listening (dark):** close, status, waveform while listening, earlier turns, "Aapne bola", "Maine yeh samjha" cards, reply, Haan/Nahi when asked, text box for Wispr, hold-to-speak mic, "Phir se" and "Ho gaya, list dekho".
- **Order ("Order bhejo"):** per supplier: card with "Badlo", item lines, message preview, "WhatsApp pe bhejo" or "Website kholo". Sent orders and arrival tracking below.
- **Suppliers, history, profile, setup, login:** same tokens, light background.

## Where this differs from the handoff
- No prices, total or payment choice (product decision).
- Items are saved at once; the yellow button closes the screen and "Phir se" takes the last sentence back.
- Home shows what to order, not stock left on the shelf.
- A Wispr text box sits under the mic as the fallback for phones without speech recognition.
- The correction hint says to tap "Phir se", because saying an item again would add to it.
- The waveform is decorative.

## Motion
The waveform and the button press only; off with reduced motion.
