"""End-to-end run of StockBol in a mobile browser, with no API keys (on-device parser). WhatsApp is never really opened.

    python3 test/demo.spec.py
"""
import base64
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "test" / "screenshots"
failures = []
errors = []


def check(name, condition, detail=""):
    print(("PASS " if condition else "FAIL ") + name + ("" if condition else f"  -> {detail}"))
    if not condition:
        failures.append(name)


def server(port):
    env = dict(os.environ, PORT=str(port), SUPABASE_URL="http://localhost:3499", SUPABASE_SECRET_KEY="sb_secret_test", APP_SECRET="test", ANTHROPIC_API_KEY="", ELEVENLABS_API_KEY="", DEMO_SUPPLIER_NUMBER="+910000000000")
    process = subprocess.Popen(["node", "dev-server.js"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            urllib.request.urlopen(f"http://localhost:{port}/", timeout=1)
            return process
        except OSError:
            time.sleep(0.1)
    process.kill()
    sys.exit("server did not start")


def screen(page):
    return page.evaluate("document.body.dataset.screen")


def go(page, name):
    """Tabs are hidden on the dark listening screen; the big mic on Home opens it."""
    if screen(page) == name:
        return
    if screen(page) == "bolo":
        page.click("#close")
    if name == "bolo":
        if screen(page) != "list":
            page.click('nav [data-tab="list"]')
        page.click("#hold")
    else:
        page.click(f'nav [data-tab="{name}"]')


def profile(page):
    if screen(page) == "bolo":
        page.click("#close")
    page.click("#profile")


def ready(page):
    """Wait until the app has left setup, then open the listening screen."""
    page.wait_for_function("!document.body.hasAttribute('data-setup') && !document.getElementById('box').disabled")
    go(page, "bolo")


def phone(browser, port):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    page.on("pageerror", lambda e: errors.append(str(e)))
    # A 503 from /api/parse is expected without a key.
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "503" not in m.text else None)
    # Stand in for WhatsApp so tapping a button goes nowhere real.
    page.context.route("https://wa.me/**", lambda r: r.fulfill(status=200, body="ok"))
    page.goto(f"http://localhost:{port}/")
    sample(page)
    return page


def sample(page):
    """First open shows setup; the demo starts from the sample data."""
    page.click("text=Sample data se dekho")
    ready(page)


def send_all(page):
    """Tap every WhatsApp button, as the person would. Returns the addresses opened."""
    opened = []
    if not page.is_visible('[data-view="orders"]'):
        go(page, "orders")
    while page.locator("#orders a.button").count():
        link = page.locator("#orders a.button").first
        opened.append(link.get_attribute("href"))
        left = page.locator("#orders a.button").count()
        with page.expect_popup() as popup:
            link.click()
        popup.value.close()
        page.wait_for_function(f"document.querySelectorAll('#orders a.button').length < {left}")
    go(page, "bolo")
    return opened


def speak(page, text):
    """Type like dictation does, then wait for the 1.5 s auto-submit and the reply."""
    go(page, "bolo")
    page.evaluate("document.getElementById('reply').textContent = ''")
    page.click("#box")
    page.fill("#box", text)
    page.wait_for_function(
        "document.getElementById('reply').textContent !== '' && ['done','ask'].includes(document.body.dataset.state)", timeout=20000)
    return page.inner_text("#reply")


def expect(page, said, wanted):
    reply = speak(page, said)
    check(f"{said!r} -> {wanted!r}", wanted in reply, reply)
    return reply


def fresh(page):
    page.evaluate("localStorage.clear()")
    page.reload()
    sample(page)


def demo(page):
    started = time.time()
    expect(page, "Add 5 kg tomato by Friday", "Tamatar 5 kg, Friday tak. Add ho gaya.")
    check("box is cleared after submit", page.input_value("#box") == "")
    check("transcript stays on screen", "Add 5 kg tomato by Friday" in page.inner_text("#transcript"))
    expect(page, "Paneer khatam ho raha hai", "Kitna chahiye?")
    expect(page, "2 kg", "Paneer 2 kg add ho gaya.")
    expect(page, "Ab list order karo",
           "List mein 2 cheezein hain. Tamatar 5 kg, Fresh Mandi se. Paneer 2 kg, Gupta Dairy se. Order karun?")
    page.screenshot(path=SHOTS / "1-order-list.png")
    yes = page.locator("#actions .row").bounding_box()
    check("Haan / Nahi buttons visible without scrolling", yes["y"] + yes["height"] <= page.locator(".voice").bounding_box()["y"], yes)
    check("nothing sent before haan", not page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1')).orders.length"))
    expect(page, "Haan", "2 order taiyaar.")
    check("a WhatsApp button per order", page.locator("#actions a.button").count() == 2)
    check("not marked sent before the tap", page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1')).list.every(e => e.orderedQty === 0)"))
    page.screenshot(path=SHOTS / "2-ready.png", full_page=True)
    opened = send_all(page)
    check("WhatsApp opens to the demo number with the order",
          len(opened) == 2 and all(re.match(r"https://wa\.me/910000000000\?text=.+", u) for u in opened), opened)
    messages = page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1')).orders.map(o => o.message)")
    check("messages carry no rates or payment", not re.search("₹|UPI|उधार|कुल|एकूण|Total|Payment|भुगतान|पेमेंट", " ".join(messages)), messages)
    page.screenshot(path=SHOTS / "2-sent.png", full_page=True)
    speak(page, "Orders dikhao")
    check("voice opens Orders", page.is_visible('[data-view="orders"]'))
    check("2 orders shown", page.locator("#orders .order").count() == 2)
    text = page.inner_text("#orders")
    check("orders show Sent and no money", text.count("Sent") == 2 and "₹" not in text and "UPI" not in text, text)
    page.screenshot(path=SHOTS / "3-orders.png", full_page=True)
    go(page, "bolo")
    expect(page, "Clinic mode", "Clinic mode on.")
    expect(page, "Paracetamol 500 mg, 10 strips add karo", "Paracetamol 500 mg, 10 strips. Sahi hai?")
    stored = page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1')).list.map(e => e.name)")
    check("clinic item not saved before haan", "Paracetamol" not in stored, stored)
    page.screenshot(path=SHOTS / "4-clinic.png", full_page=True)
    expect(page, "Haan", "Paracetamol 500 mg, 10 strips add ho gaya.")
    seconds = time.time() - started
    check(f"demo path under 60 s ({seconds:.1f} s)", seconds < 60)
    go(page, "list")
    check("List shows paracetamol", "Paracetamol 500 mg" in page.inner_text("#list"))
    page.screenshot(path=SHOTS / "5-list.png", full_page=True)
    profile(page)
    page.click("text=History dekho")
    check("History has actions", page.locator("#history .event").count() >= 6)
    page.screenshot(path=SHOTS / "6-history.png", full_page=True)
    page.reload()
    ready(page)
    check("data survives reload", page.locator("#orders .order").count() == 2)


def other_flows(page):
    fresh(page)
    expect(page, "Add 5 kg tomato", "Tamatar 5 kg add ho gaya.")
    expect(page, "tamatar 3 kg aur", "Tamatar ab 8 kg.")
    expect(page, "Kya kam hai?", "List mein 1 cheez hai. Tamatar 8 kg.")
    expect(page, "asdf qwerty", "Samajh nahi aaya, phir se boliye.")
    expect(page, "...", "Samajh nahi aaya, phir se boliye.")
    expect(page, "zucchini chahiye", "Yeh kya hai? Naam dobara boliye.")
    expect(page, "piaz 3 kg", "Aapne pyaaz bola?")
    expect(page, "haan", "Pyaaz 3 kg add ho gaya.")
    expect(page, "50 kg tamatar add karo", "5 kg ya 50 kg?")
    expect(page, "paanch", "Tamatar ab 13 kg.")
    expect(page, "pachan kilo aloo", "5 kg ya 50 kg?")
    expect(page, "pachaas", "Aloo 50 kg add ho gaya.")
    expect(page, "5 packet paneer add karo", "5 kg ya 5 packets?")
    expect(page, "kilo", "Paneer 5 kg add ho gaya.")
    expect(page, "Aloo aa gaya", "Aloo aa gaya, list se hata diya.")
    expect(page, "Aloo aa gaya", "Aloo list mein nahi hai.")
    expect(page, "५०० ग्राम पनीर जोड़ो", "Paneer ab 5.5 kg.")  # replies stay in the chosen language

    fresh(page)
    speak(page, "Add 5 kg tomato")
    expect(page, "Tomato abhi chahiye", "Tamatar 5 kg, Fresh Mandi se. Order karun?")
    expect(page, "tamatar Sharma se", "Sharma Traders se. Order karun?")
    expect(page, "theek hai", "Order karun? Haan ya nahi.")
    expect(page, "ok", "Order karun? Haan ya nahi.")
    check("nothing sent without haan", page.locator("#orders .order").count() == 0)
    expect(page, "haan", "1 order taiyaar.")
    send_all(page)
    expect(page, "Tomato aa gaya", "Tamatar aa gaya, list se hata diya.")
    check("order marked Received", "Received" in page.inner_text("#orders"))

    fresh(page)
    speak(page, "Add 5 kg tomato")
    speak(page, "Tomato abhi chahiye")
    expect(page, "cancel", "Theek hai, cancel kar diya.")
    expect(page, "haan", "Samajh nahi aaya")
    check("cancel sends nothing", page.locator("#orders .order").count() == 0)
    speak(page, "Tomato abhi chahiye")

    speak(page, "Add 2 kg paneer")
    speak(page, "Ab list order karo")
    expect(page, "Tamatar Sharma se", "Tamatar 5 kg, Sharma Traders se. Order karun?")
    expect(page, "Paneer Shree Dairy se", "Paneer 2 kg, Shree Dairy se. Order karun?")
    expect(page, "haan", "2 order taiyaar.")
    send_all(page)
    expect(page, "list order karo", "Sab order ho chuka hai.")

    fresh(page)
    speak(page, "clinic mode")
    expect(page, "peracetamol add karo", "Kitne mg?")
    expect(page, "500", "Kitna chahiye?")
    expect(page, "10 strips", "Paracetamol 500 mg, 10 strips. Sahi hai?")
    expect(page, "nahi", "cancel")
    expect(page, "ORS 20 packet add karo", "ORS 20 packets. Sahi hai?")
    speak(page, "haan")
    expect(page, "ORS abhi chahiye", "ORS 20 packets. Sahi hai?")
    expect(page, "haan", "ORS 20 packets, Apollo Distributors se. Order karun?")  # no picking


def answers(page):
    fresh(page)
    speak(page, "paneer khatam ho raha hai")
    expect(page, "zucchini do kilo", "Samajh nahi aaya")
    expect(page, "arre bhai do kilo daal do", "Paneer 2 kg add ho gaya.")


def model_replies(page):
    """The app must stay safe whatever the language model returns."""
    fresh(page)
    answer = {}
    page.route("**/api/parse", lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps(answer)))

    def model(intent, items=(), confidence=0.95, **extra):
        answer.clear()
        answer.update(dict(intent=intent, items=list(items), confidence=confidence, reply="", supplier=None,
                           tab=None, mode=None, clarify=None), **extra)

    def one(name, qty=None, unit=None, strength=None):
        return dict(name=name, qty=qty, unit=unit, strength=strength, needed_by=None)

    stored = "JSON.parse(localStorage.getItem('stockbol.v1')).list.length"
    model("add", [one("Tamatar", 5, "kg")], 0.5, reply="Tamatar chahiye?")
    expect(page, "tamatar shayad", "Tamatar chahiye?")
    check("low confidence saves nothing", page.evaluate(stored) == 0)
    model("add", [one("Tamatar")], 0.6, clarify={"type": "qty", "options": ["5", "50"]})
    expect(page, "paach kilo tamatar", "5 kg ya 50 kg?")
    model("add", [one("zucchini", 2, "kg")])
    expect(page, "zucchini do kilo", "Yeh kya hai?")
    model("add", [one("tomato", 5, "kg")])
    expect(page, "tamatar paanch kilo daal dena", "Tamatar 5 kg add ho gaya.")
    model("order_list")
    speak(page, "sab mangwa lo bhai")
    check("model order list asks before sending", "Order karun?" in page.inner_text("#reply"))
    model("confirm")
    expect(page, "theek lag raha hai bhejna chahiye", "Haan ya nahi")
    check("model confirm never sends", page.locator("#orders .order").count() == 0)
    page.unroute("**/api/parse")


STORE = "JSON.parse(localStorage.getItem('stockbol.v1'))"


def shot(page, name):
    page.wait_for_timeout(300)
    page.screenshot(path=SHOTS / f"{name}.png", full_page=True)


def small_targets(page):
    """Visible controls smaller than a comfortable 44px tap."""
    return page.evaluate("""() => [...document.querySelectorAll('button, input, select, textarea, a.button')]
        .map(n => [n.textContent.trim() || n.getAttribute('aria-label') || n.id, n.getBoundingClientRect()])
        .filter(([, r]) => r.width && (r.height < 43.5 || r.width < 43.5)).map(([n, r]) => `${n} ${r.width}x${r.height}`)""")


def dictate(page, text, rows):
    page.fill("#s-box", text)
    page.wait_for_function(f"document.querySelectorAll('.item-row').length === {rows}", timeout=15000)


def onboarding(page):
    page.evaluate("localStorage.clear()")
    page.reload()
    page.wait_for_selector("text=Shuru karo")
    check("setup hides the tabs", not page.is_visible("nav"))
    shot(page, "s1-welcome")
    page.click("text=Shuru karo")
    page.click("button:text-is('Aage')")
    check("empty name is not accepted", page.is_visible(".form-error"))
    page.fill("#setup-input", "Meena.")
    shot(page, "s2-name")
    page.keyboard.press("Enter")
    page.fill("#setup-input", "Meena Kirana")
    page.click("button:text-is('Aage')")
    shot(page, "s3-type")
    page.click(".tiles button[data-value='shop']")
    page.click(".chips button[data-value='Kirana']")
    page.fill("#setup-sells", "atta, chawal, sabun")
    shot(page, "s4-kind")
    page.click("button:text-is('Aage')")
    page.reload()
    page.wait_for_selector("text=Aapke supplier")
    check("setup resumes after a reload", True)

    # a WhatsApp supplier, items by voice
    page.click("text=Supplier jodo")
    page.fill("#s-name", "Gopal Traders")
    page.click("text=Supplier save karo")
    check("number is required", "WhatsApp number" in page.inner_text("#s-error"))
    page.fill("#s-whatsapp", "98765 43210")
    dictate(page, "atta kilo, surf excel packet", 2)
    check("box clears after dictation", page.input_value("#s-box") == "")
    check("no rate or payment fields", not re.search("daam|₹|UPI|Udhaar", page.inner_text(".form")) and not page.locator(".form input[type=number]").count())
    check("no small tap targets in the form", not small_targets(page), small_targets(page))
    shot(page, "s5-supplier")
    page.click("text=Supplier save karo")

    # a website supplier, items read from the site
    page.click("text=Supplier jodo")
    page.fill("#s-name", "Metro Online")
    page.click(".segment button[data-value='website']")
    page.fill("#s-website", "metro.example.com")
    asked = []

    def site(route):
        asked.append(json.loads(route.request.post_data))
        route.fulfill(status=200, content_type="application/json", body=json.dumps(
            {"items": [{"name": "Sabun", "unit": "piece"}, {"name": "Biscuit", "unit": "packet"}]}))

    page.route("**/api/items", site)
    page.click("text=Website se padho")
    page.wait_for_function("document.querySelectorAll('.item-row').length === 2")
    page.unroute("**/api/items")
    check("website address sent", asked == [{"url": "https://metro.example.com/"}], asked)
    page.click("[aria-label='Biscuit hatao']")
    page.click("text=Supplier save karo")
    check("both suppliers listed", page.locator(".step .card").count() == 2)
    shot(page, "s6-suppliers")
    page.click("text=Ho gaya")
    shot(page, "s7-done")
    page.click("text=Shuru karein")
    ready(page)
    page.reload()
    ready(page)
    check("board shows the business name", page.inner_text("#board-name") == "Meena Kirana")
    saved = page.evaluate(STORE)
    check("profile remembered", saved["profile"] == {"name": "Meena", "business": "Meena Kirana", "type": "shop", "kind": "Kirana", "sells": "atta, chawal, sabun"}, saved["profile"])
    check("suppliers remembered", [s["name"] for s in saved["suppliers"]] == ["Gopal Traders", "Metro Online"])
    check("number saved with country code", saved["suppliers"][0]["contact"]["whatsapp"] == "919876543210")
    shot(page, "s8-bolo")

    # use what was set up
    expect(page, "Add 2 surf excel", "Surf Excel 2 packets add ho gaya.")
    expect(page, "sabun 4 piece add karo", "Sabun 4 pieces add ho gaya.")
    expect(page, "list order karo", "Surf Excel 2 packets, Gopal Traders se. Sabun 4 pieces, Metro Online se. Order karun?")
    expect(page, "Gopal se sabun", "yeh nahi bechte")
    expect(page, "cancel", "cancel")
    go(page, "suppliers")
    page.locator("#suppliers .supplier-card").first.locator("text=Badlo").click()
    check("edit form is filled", page.input_value("#s-name") == "Gopal Traders" and page.locator(".item-row").count() == 2)
    page.locator("[aria-label='Atta ki unit']").select_option("packet")
    page.click("text=Supplier save karo")
    check("new unit saved", "Atta (packet)" in page.inner_text("#suppliers"))
    go(page, "bolo")
    expect(page, "list order karo", "Order karun?")
    check("nothing sent before haan", not page.evaluate(STORE)["orders"])
    expect(page, "haan", "1 order taiyaar. Button dabakar WhatsApp se bhejiye. 1 order website pe karna hai.")
    chat = page.locator("#actions a.button", has_text="Gopal")
    check("WhatsApp button uses the supplier's number", chat.get_attribute("href").startswith("https://wa.me/919876543210?text="), chat.get_attribute("href"))
    link = page.locator("#actions a.button", has_text="Metro")
    check("website button offered", link.count() == 1 and link.get_attribute("href") == "https://metro.example.com/", link.count())
    shot(page, "s9-website-order")
    listed = {e["name"]: e["orderedQty"] for e in page.evaluate(STORE)["list"]}
    check("nothing marked ordered before its button is tapped", listed == {"Surf Excel": 0, "Sabun": 0}, listed)
    page.context.route("https://metro.example.com/**", lambda r: r.fulfill(status=200, body="ok"))
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    with page.expect_popup() as popup:
        link.click()
    popup.value.close()
    page.wait_for_timeout(300)
    check("order text copied", "Metro Online" in page.evaluate("navigator.clipboard.readText()"))
    with page.expect_popup() as popup:
        chat.click()
    popup.value.close()
    page.wait_for_function(STORE + ".orders.every(o => o.status === 'sent')")
    check("order text copied", "Metro Online" in page.evaluate("navigator.clipboard.readText()"))

    # suppliers tab and profile
    speak(page, "suppliers dikhao")
    check("voice opens Suppliers", page.is_visible('[data-view="suppliers"]'))
    check("saved contacts shown", "+919876543210" in page.inner_text("#suppliers"))
    shot(page, "t1-suppliers")
    page.once("dialog", lambda d: d.accept())
    page.locator("#suppliers .supplier-card").nth(1).locator("text=Hatao").click()
    check("supplier removed", page.locator("#suppliers .supplier-card").count() == 1)
    go(page, "orders")
    check("old orders still show", page.locator("#orders .order").count() == 2)
    profile(page)
    shot(page, "t2-profile")
    check("profile sheet shows the owner", "Meena, Shop, Kirana" in page.inner_text("#sheet"))
    page.click("text=Profile badlo")
    page.fill("#setup-input", "Meena Devi")
    page.keyboard.press("Enter")
    page.fill("#setup-input", "Meena General Store")
    page.keyboard.press("Enter")
    page.click(".tiles button[data-value='shop']")
    page.click("button:text-is('Aage')")
    ready(page)
    saved = page.evaluate(STORE)
    check("profile edit keeps data", page.inner_text("#board-name") == "Meena General Store" and len(saved["suppliers"]) == 1 and len(saved["orders"]) == 2)
    check("no small tap targets on Bolo", not small_targets(page), small_targets(page))
    profile(page)
    page.click("#sheet >> text=Log out")
    page.wait_for_selector("text=Apna account chuniye")
    check("log out keeps the account", page.evaluate(STORE)["profile"]["business"] == "Meena General Store")
    shot(page, "a1-choose")

    # a second, separate account
    page.click("text=Sample data se dekho")
    ready(page)
    check("second account starts empty", page.inner_text("#board-name") == "Demo Rasoi" and page.locator("#orders .order").count() == 0)
    expect(page, "Add 3 kg onion", "Pyaaz 3 kg add ho gaya.")
    profile(page)
    shot(page, "a2-sheet")
    page.click("#sheet >> text=Meena General Store")
    page.wait_for_function("document.getElementById('board-name').textContent === 'Meena General Store'")
    check("switching shows that account's data", page.locator("#orders .order").count() == 2 and "Pyaaz" not in page.evaluate("document.getElementById('list').textContent"))
    profile(page)
    page.once("dialog", lambda d: d.accept())
    page.click("text=Account delete karo")
    page.wait_for_selector("text=Apna account chuniye")
    check("delete erases only that account", page.evaluate("localStorage.getItem('stockbol.v1')") is None and page.locator("button.account").count() == 1)
    page.click("button.account")
    ready(page)
    check("the other account survives", page.inner_text("#board-name") == "Demo Rasoi" and "Pyaaz" in page.evaluate("document.getElementById('list').textContent"))


def voice_out(page):
    """Replies are sent to /api/speak and the returned audio is played."""
    asked = []

    def audio(route):
        asked.append(json.loads(route.request.post_data))
        route.fulfill(status=200, content_type="audio/wav", body=base64.b64decode(
            "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA="))

    page.route("**/api/speak", audio)
    fresh(page)
    with page.expect_response("**/api/speak"):
        speak(page, "Add 5 kg tomato")
    check("reply sent to be spoken", asked == [{"text": "Tamatar 5 kg add ho gaya.", "lang": "hinglish"}], asked)
    page.unroute("**/api/speak")


def categories(page):
    """"All the vegetables and fruits" covers every item in both, with nothing more to answer."""
    page.evaluate("localStorage.clear()")
    page.reload()
    page.click("text=Shuru karo")
    page.fill("#setup-input", "Meena")
    page.keyboard.press("Enter")
    page.fill("#setup-input", "Meena Cafe")
    page.keyboard.press("Enter")
    page.click(".tiles button[data-value='restaurant']")
    page.click("button:text-is('Aage')")
    page.click("text=Supplier jodo")
    page.fill("#s-name", "Raju Mandi")
    page.fill("#s-whatsapp", "98765 43210")
    page.fill("#s-box", "supplier has all the vegetables and fruits")
    page.wait_for_function("document.querySelectorAll('.chips button[aria-pressed=true]').length === 2", timeout=15000)
    check("no item rows to confirm", page.locator(".item-row").count() == 0 and not page.is_visible("#s-error"))
    shot(page, "s10-categories")
    page.click("text=Supplier save karo")
    check("supplier card shows the categories", "Saari sabzi, Saare phal" in page.inner_text(".step .card"))
    page.click("text=Ho gaya")
    page.click("text=Shuru karein")
    ready(page)
    expect(page, "add 2 kg cucumber", "Kheera 2 kg add ho gaya.")
    expect(page, "apple 3 kg add karo", "Seb 3 kg add ho gaya.")
    expect(page, "paneer 1 kg add karo", "Paneer 1 kg add ho gaya.")

    # a name the app has never heard, placed in a category by the model
    page.route("**/api/parse", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(
        {"intent": "add", "confidence": 0.95, "reply": "", "supplier": None, "tab": None, "mode": None, "clarify": None, "items": [
            {"name": "dragon fruit", "qty": 4, "unit": "piece", "strength": None, "needed_by": None, "category": "fruits"}]})))
    expect(page, "dragon fruit chaar piece mangwana hai", "Dragon fruit 4 pieces add ho gaya.")
    page.unroute("**/api/parse")
    reply = expect(page, "list order karo", "Order karun?")
    check("category supplier gets vegetables and fruit", all(f"{n}" in reply for n in ["Kheera 2 kg, Raju Mandi se", "Seb 3 kg, Raju Mandi se", "Dragon fruit 4 pieces, Raju Mandi se"]), reply)
    check("nobody sells paneer", "Paneer ke liye supplier nahi mila." in reply, reply)


def tracking(page):
    """Tick off deliveries and delete items and orders, by tap and by voice."""
    fresh(page)
    for said in ["Add 5 kg tomato", "Add 3 kg onion", "Add 2 kg paneer", "list order karo", "haan"]:
        speak(page, said)
    send_all(page)
    go(page, "orders")
    mandi = page.locator("#orders .order", has_text="Fresh Mandi")
    mandi.locator("button:text-is('Aa gaya')").first.click()
    check("partial delivery counted", "1/2 aaya" in mandi.inner_text(), mandi.inner_text())
    names = [e["name"] for e in page.evaluate(STORE)["list"]]
    check("arrived item leaves the list", len(names) == 2, names)
    check("no small tap targets on Orders", not small_targets(page), small_targets(page))
    shot(page, "t3-tracking")
    mandi.locator("button:text-is('Aa gaya')").click()
    check("order received once all items come", "Received" in mandi.inner_text(), mandi.inner_text())
    page.once("dialog", lambda d: d.dismiss())
    page.locator("#orders .order", has_text="Gupta Dairy").locator("text=Delete").click()
    check("delete asks first", page.locator("#orders .order").count() == 2)
    page.once("dialog", lambda d: d.accept())
    page.locator("#orders .order", has_text="Gupta Dairy").locator("text=Delete").click()
    saved = page.evaluate(STORE)
    check("deleted order takes its items off the list", len(saved["orders"]) == 1 and saved["list"] == [], saved["list"])

    go(page, "bolo")
    speak(page, "Add 4 kg potato")
    speak(page, "Add 1 kg tomato")
    expect(page, "aloo hata do", "Aloo list se delete kar diya.")
    go(page, "list")
    shot(page, "t4-list")
    check("no small tap targets on List", not small_targets(page), small_targets(page))
    page.click("#list .item-main")
    page.once("dialog", lambda d: d.accept())
    page.locator("#list .buttons").locator("text=Delete").click()
    check("list item deleted by tap", page.evaluate(STORE)["list"] == [])


def languages(page):
    """Screens, replies and the spoken language follow the chosen language, whatever is typed."""
    page.evaluate("localStorage.clear()")
    page.reload()
    page.click(".languages button[data-value='mr']")
    page.wait_for_selector("text=नमुना डेटाने पहा")
    shot(page, "l1-welcome-mr")
    page.click("text=नमुना डेटाने पहा")
    ready(page)
    check("page text translated", page.text_content('[data-tab="orders"]').strip() == "ऑर्डर" and page.get_attribute("#box", "placeholder") == "टॅप करा, Wispr ने बोला")
    expect(page, "Add 5 kg tomato", "टोमॅटो 5 किलो ॲड झालं.")
    expect(page, "list order karo", "ऑर्डर करू?")
    shot(page, "l2-order-mr")
    check("Marathi yes and no buttons", page.locator("#actions .row button").all_inner_texts() == ["हो", "नाही"])
    expect(page, "हो", "1 ऑर्डर तयार.")
    send_all(page)
    for tab in ["list", "orders", "suppliers"]:
        go(page, tab)
        check(f"no small tap targets, {tab} (mr)", not small_targets(page), small_targets(page))
        shot(page, f"l3-{tab}-mr")
    for code, orders, reply in [("en", "Orders", "Onion 2 kg added."), ("hi", "ऑर्डर", "प्याज़ 2 किलो")]:
        profile(page)
        page.click(f"[data-language='{code}']")
        ready(page)
        check(f"{code} screens", page.text_content('[data-tab="orders"]').strip() == orders)
        expect(page, "pyaaz 2 kg add karo" if code == "en" else "aloo 1 kg add karo", reply if code == "en" else "आलू 1 किलो ऐड हो गया।")
    profile(page)
    shot(page, "l4-sheet-hi")


def login(browser):
    """Make a login on one phone, open it on a second, and watch changes travel both ways."""
    first = phone(browser, 3411)
    store = "JSON.parse(localStorage.getItem(JSON.parse(localStorage.getItem('stockbol.accounts')).active))"
    expect(first, "Add 5 kg tomato", "Tamatar 5 kg add ho gaya.")
    profile(first)
    first.click("text=Phone login banao")
    first.fill("#l-phone", "98765 43210")
    first.fill("#l-pin", "482915")
    first.fill("#l-again", "482916")
    first.click("button:text-is('Login banao')")
    check("PINs must match", "ek jaise nahi" in first.inner_text("#l-error"))
    shot(first, "g1-register")
    first.fill("#l-again", "482915")
    first.click("button:text-is('Login banao')")
    ready(first)
    profile(first)
    check("profile shows the login", "+919876543210" in first.inner_text("#sheet"))
    shot(first, "g2-logged-in")
    first.click("text=Band karo")

    second = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True).new_page()
    second.on("pageerror", lambda e: errors.append(str(e)))
    second.goto("http://localhost:3411/")
    second.click("text=Phone number se login")
    second.fill("#l-phone", "9876543210")
    second.fill("#l-pin", "000000")
    second.click("button:text-is('Login karo')")
    second.wait_for_selector("#l-error:not([hidden])")
    check("wrong PIN refused", "galat" in second.inner_text("#l-error"))
    shot(second, "g3-login")
    second.fill("#l-pin", "482915")
    second.click("button:text-is('Login karo')")
    ready(second)
    names = [e["name"] for e in second.evaluate(store)["list"]]
    check("second phone gets the list and chat", names == ["Tamatar"] and "5 kg tomato" in second.inner_text('[data-view="bolo"]'), names)
    check("the PIN is not kept on the phone", "482915" not in second.evaluate("JSON.stringify(localStorage)"))

    expect(second, "Add 2 kg paneer", "Paneer 2 kg add ho gaya.")
    expect(first, "Add 3 kg onion", "Pyaaz 3 kg add ho gaya.")  # both changed before either synced the other
    both = "JSON.parse(localStorage.getItem(JSON.parse(localStorage.getItem('stockbol.accounts')).active)).list.length === 3"
    for page in (first, second):
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        page.wait_for_function(both, timeout=20000)
    first.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    check("both phones end with all three items", [len(p.evaluate(store)["list"]) for p in (first, second)] == [3, 3])

    expect(first, "paneer hata do", "delete")
    second.wait_for_timeout(1500)
    second.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    second.wait_for_function(both.replace("=== 3", "=== 2"), timeout=20000)
    check("a deletion travels too", "Paneer" not in second.evaluate("document.getElementById('list').textContent"))

    profile(second)
    second.click("#sheet >> text=Log out")
    second.wait_for_selector("text=Phone number se login")
    check("log out removes the account from that phone", second.locator("button.account").count() == 0 and "Pyaaz" not in second.evaluate("JSON.stringify(localStorage)"))
    second.context.close()
    first.reload()
    ready(first)
    check("the first phone stays logged in", len(first.evaluate(store)["list"]) == 2)
    profile(first)
    first.once("dialog", lambda d: d.accept())
    first.click("text=Account delete karo")
    first.wait_for_selector("text=Phone number se login")


def chat(page):
    """The conversation stays on screen and goes to the model, so follow-ups work."""
    fresh(page)
    sent = []
    answer = {}

    def model(route):
        sent.append(json.loads(route.request.post_data))
        route.fulfill(status=200, content_type="application/json", body=json.dumps(answer))

    def reply_with(intent, reply="", items=()):
        answer.clear()
        answer.update(intent=intent, items=list(items), confidence=0.95, reply=reply, supplier=None, tab=None, mode=None, clarify=None)

    page.route("**/api/parse", model)
    item = {"name": "Paneer", "unit": "kg", "strength": None, "needed_by": None, "category": "dairy"}
    reply_with("add", items=[dict(item, qty=2)])
    speak(page, "bhai paneer do kilo likh dena")
    reply_with("add", items=[dict(item, qty=1)])
    expect(page, "uska ek aur", "Paneer ab 3 kg.")
    context = sent[-1]["context"]
    check("model gets the earlier turns", context["chat"] == [{"user": "bhai paneer do kilo likh dena", "app": "Paneer 2 kg add ho gaya."}], context["chat"])
    check("model gets the last item and suppliers", context["lastItem"] == "Paneer" and context["supplies"][0]["name"] == "Fresh Mandi")
    check("earlier turns stay on screen", page.locator("#thread .said").count() == 2 and "likh dena" in page.inner_text("#thread"))

    reply_with("order_list")
    expect(page, "list order karo", "Order karun?")
    reply_with("answer", "Paneer Gupta Dairy deta hai.")
    reply = expect(page, "paneer kaun deta hai Sharma ya Gupta?", "Paneer Gupta Dairy deta hai. Order karun? Haan ya nahi.")
    check("a question keeps the order waiting", page.locator("#actions .row").count() == 1)
    reply = expect(page, "kyun nahi Shree?", "Order karun?")
    check("a question with nahi does not cancel", "cancel" not in reply, reply)
    box = page.locator(".voice").bounding_box()
    buttons = page.locator("#actions .row").bounding_box()
    check("newest buttons sit above the voice box", buttons["y"] + buttons["height"] <= box["y"] + 1, (buttons, box))
    shot_view = SHOTS / "c1-chat.png"
    page.screenshot(path=shot_view)

    page.reload()
    ready(page)
    check("chat survives a reload", "likh dena" in page.inner_text("#thread") and "kyun nahi" in page.inner_text("#heard"))
    check("the open question survives a reload", page.locator("#actions .row").count() == 1)
    expect(page, "haan", "1 order taiyaar.")
    orders_before = page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1')).orders.length")
    reply_with("answer", "Abhi Gupta Dairy ka order bheja nahi gaya.")
    speak(page, "kya order bhej diya?")
    check("the model gets recent orders", sent[-1]["context"]["orders"][0]["status"] == "not sent yet", sent[-1]["context"]["orders"])
    check("a question creates no order", page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1')).orders.length") == orders_before == 1)

    page.click("#newchat")
    saved = page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1'))")
    check("new chat clears the conversation only", saved["chat"] == [] and saved["lastItem"] is None and len(saved["list"]) == 1 and len(saved["orders"]) == 1)
    check("new chat screen", page.locator("#thread .said").count() == 0 and not page.is_visible("#heard") and "Boliye" in page.inner_text("#reply"))
    page.unroute("**/api/parse")


FULL = ("रुको, रुको, अभी order नहीं करना: - 5 kg प्याज - garlic - cherry tomatoes, 1 kg - चीनी, 5 kg - rice, 2 kg"
        " - मूंग दाल - अरहर की दाल दोनों 2 kg। अभी order करना है")
SEVEN = {"Pyaaz": 5, "Lehsun": None, "Cherry Tamatar": 1, "Cheeni": 5, "Chawal": 2, "Moong Dal": 2, "Toor Dal": 2}


def rush(page):
    """Needed soon: the app comes back with what was asked and what else is waiting."""
    state = lambda: page.evaluate(STORE)
    fresh(page)
    speak(page, "add 3 kg paneer")
    reply = speak(page, "5 kg tamatar 2 ghante mein chahiye")
    check("urgent: says what was asked", "2 ghante mein chahiye: Tamatar 5 kg" in reply, reply)
    check("urgent: shows the rest of the list and asks", "List mein aur bhi hai: Paneer 3 kg" in reply and "poori list?" in reply and "Sab order karun?" not in reply, reply)
    check("urgent: nothing ordered yet", len(state()["orders"]) == 0)
    shot(page, "r1-urgent")
    reply = speak(page, "poori list")
    check("'poori list' shows everything and still asks", "Poori list: Tamatar 5 kg, Paneer 3 kg. Order karun?" in reply and len(state()["orders"]) == 0, reply)
    speak(page, "haan")
    orders = state()["orders"]
    check("haan orders the whole list", sorted(i["name"] for o in orders for i in o["items"]) == ["Paneer", "Tamatar"], orders)
    check("the supplier is told it is urgent", all("2 घंटे में" in o["message"] for o in orders if any(i["name"] == "Tamatar" for i in o["items"])), [o["message"] for o in orders])

    fresh(page)
    speak(page, "add 3 kg paneer")
    speak(page, "tamatar jaldi chahiye")
    reply = speak(page, "5 kg")
    check("urgent: asks the quantity first, then comes back", "jaldi se jaldi chahiye: Tamatar 5 kg" in reply and "Paneer 3 kg" in reply, reply)
    reply = speak(page, "Sharma Traders")
    check("a supplier named in reply is used", "Sharma Traders" in reply and "Order karun?" in reply, reply)
    speak(page, "haan")
    orders = state()["orders"]
    check("haan orders only the urgent item", [i["name"] for o in orders for i in o["items"]] == ["Tamatar"] and orders[0]["supplier"] == "Sharma Traders", orders)

    fresh(page)
    speak(page, "add 3 kg paneer")
    speak(page, "5 kg tamatar aaj chahiye")
    speak(page, "paneer bhi")
    reply = page.inner_text("#reply")
    check("'paneer bhi' joins the order without listing it twice", "Paneer 3 kg" in reply and "Tamatar 5 kg" in reply and "Order karun?" in reply and len(state()["list"]) == 2, reply)
    speak(page, "nahi")
    check("nahi orders nothing and keeps the list", len(state()["orders"]) == 0 and len(state()["list"]) == 2)


def next_steps(page):
    """Ordering without a quantity, older duplicate items, and what happens next."""
    state = lambda: page.evaluate(STORE)
    fresh(page)
    reply = speak(page, "order tamatar aur pyaaz")
    check("no quantity: asks how much", "Tamatar, Pyaaz: kitna chahiye?" in reply, reply)
    reply = speak(page, "5 kg each")
    check("quantity given: then asks to order", "order karun?" in reply.lower() and [e["qty"] for e in state()["list"]] == [5, 5], reply)

    fresh(page)
    speak(page, "5 kg tamatar abhi chahiye")
    check("urgent: the filled message and send button are right there", page.locator("#actions a.send").count() == 1 and "टमाटर" in page.inner_text("#actions .preview"))
    check("urgent: nothing sent without a yes", len(state()["orders"]) == 0)
    go(page, "list")
    check("list says what is next", "Agla kaam: Abhi order karein" in page.inner_text("#list"), page.inner_text("#list"))
    go(page, "bolo")
    page.click("#actions a.send")
    page.wait_for_function(f"{STORE}.orders.length === 1")
    go(page, "list")
    page.click("[data-filter=all]")
    check("after sending, next is delivery", "Delivery ka intezaar" in page.inner_text("#list"), page.inner_text("#list"))

    fresh(page)
    page.evaluate("""() => { const s = JSON.parse(localStorage.getItem('stockbol.v1'));
      s.items.push({name: 'Tomatoes', en: 'Tomatoes', hi: 'Tomatoes', mr: 'Tomatoes', aliases: ['tomatoes'], unit: 'kg', category: 'vegetables'});
      s.suppliers = [{name: 'Ramu', aliases: ['ramu'], items: [{name: 'Tomatoes', unit: 'box'}], categories: [], language: 'hi', contact: {whatsapp: 'demo', website: null}}];
      localStorage.setItem('stockbol.v1', JSON.stringify(s)); }""")
    page.reload()
    page.wait_for_selector("[data-view=list]:not([hidden])")
    go(page, "bolo")
    speak(page, "add 2 kg tomato")
    reply = speak(page, "list order karo")
    check("an older duplicate item and another unit still find the supplier", "Ramu" in reply and "supplier nahi mila" not in reply, reply)


def batches(page):
    """Several items in one sentence, with the model replaced by a stand-in."""
    answer = {}
    calls = []

    def model(route):
        calls.append(json.loads(route.request.post_data))
        route.fulfill(status=200, content_type="application/json", body=json.dumps(answer))

    def reply_with(intent, items=(), order_now="no", confidence=0.95, reply="", clarify=None):
        answer.clear()
        answer.update(intent=intent, order_now=order_now, confidence=confidence, reply=reply, supplier=None, tab=None, mode=None, clarify=clarify,
                      items=[dict(name=n, qty=q, unit="kg" if q else None, strength=None, needed_by=None, category="grocery") for n, q in items])

    listed = lambda: {e["name"]: e["qty"] for e in page.evaluate(STORE)["list"]}
    orders = lambda: len(page.evaluate(STORE)["orders"])
    seven = list(SEVEN.items())
    page.route("**/api/parse", model)

    fresh(page)
    reply_with("add", [("Pyaaz", 5), ("garlic", None), ("cherry tomatoes", 1), ("Cheeni", 5), ("rice", 2), ("moong dal", 2), ("arhar dal", 2)], "unclear")
    reply = speak(page, FULL)
    check("full example: 7 items with their quantities", listed() == SEVEN, listed())
    check("full example: one summary line", "7 cheezein add: pyaaz 5 kg, lehsun (kitna?), cherry tamatar 1 kg" in reply, reply)
    check("full example: one order question", reply.count("Sab order karun?") == 1 and reply.count("?") == 2, reply)
    check("full example: nothing ordered yet", orders() == 0)
    shot(page, "b1-full-example")
    reply = speak(page, "सारे आठ कर दो")
    check("'saare aath kar do' does not ask about kg", "7 kg" not in reply and "8 kg" not in reply and len(calls) == 1, reply)
    check("'saare aath kar do' keeps all seven", listed() == SEVEN, listed())
    check("'saare aath' never confirms the order", orders() == 0 and page.locator("#actions .row").count() == 1)
    reply = speak(page, "पता नहीं, जो भी मैंने बोला, वो सबको एक-एक करके add कर दो")
    check("'jo bola wo karo' goes ahead without a question", "kitna chahiye" not in reply.lower() and "ya 8" not in reply and listed() == SEVEN, reply)
    reply = speak(page, "अरे, जो पहले था वो पढ़ के बोलो ना यार")
    check("read back names every item", all(n in reply for n in ["Pyaaz 5 kg", "Lehsun (qty baaki)", "Toor Dal 2 kg"]) and len(calls) == 1, reply)
    reply = expect(page, "haan", "order taiyaar")
    check("haan makes the orders", orders() > 0)

    fresh(page)
    reply_with("add", [("Pyaaz", 5), ("garlic", None), ("cherry tomato", 1)])
    reply = speak(page, "5 kg pyaaz, garlic, 1 kg cherry tomato")
    check("2 complete, 1 missing", listed() == {"Pyaaz": 5, "Lehsun": None, "Cherry Tamatar": 1}, listed())
    check("missing quantity asked in the one line", reply.count("kitna?") == 1 and "Sab order" not in reply, reply)
    go(page, "list")
    check("list marks the missing quantity", "qty baaki" in page.inner_text("#list"))
    go(page, "bolo")
    reply_with("add", [("garlic", 2)])
    speak(page, "lehsun do kilo")
    check("the missing quantity is filled, not duplicated", listed() == {"Pyaaz": 5, "Lehsun": 2, "Cherry Tamatar": 1}, listed())

    fresh(page)
    reply_with("add", [("moong", None), ("arhar", 2)])
    speak(page, "moong aur arhar dono 2 kg")
    check("dono is kept even if the model drops one", listed() == {"Moong Dal": 2, "Toor Dal": 2}, listed())

    fresh(page)
    reply_with("add", [("moong", 2), ("arhar", 2)])
    speak(page, "moong aur arhar dono 2 kg")
    check("dono: 2 kg each", listed() == {"Moong Dal": 2, "Toor Dal": 2}, listed())

    fresh(page)
    reply_with("add", [("Pyaaz", 5), ("Chawal", 2)], "no")
    reply = speak(page, "pyaaz 5 kg chawal 2 kg sab add karo, order mat karna")
    check("added, no order question", listed() == {"Pyaaz": 5, "Chawal": 2} and "order karun" not in reply.lower() and orders() == 0, reply)
    reply = speak(page, "sab add karo, order mat karna")
    check("repeating it orders nothing", orders() == 0 and "karun" not in reply.lower(), reply)

    fresh(page)
    reply_with("add", [("Pyaaz", None), ("Chawal", 2), ("Cheeni", None)], clarify={"type": "qty", "options": ["7", "8"]})
    reply = speak(page, "pyaaz, chawal 2 kg, cheeni saat aath")
    check("only the doubtful item waits", listed() == {"Chawal": 2, "Cheeni": None} or listed() == {"Chawal": 2}, listed())
    before = len(calls)
    reply = speak(page, "saare aath kar do")
    check("after a batch: all added, no kg question", set(listed()) == {"Pyaaz", "Chawal", "Cheeni"} and "kg ya" not in reply and len(calls) == before, (reply, listed()))

    fresh(page)
    reply_with("add", [("Tamatar", 50), ("Chawal", 2)])
    speak(page, "tamatar pachaas kilo aur chawal 2 kg")
    check("an unusual amount waits, the rest is saved", listed() == {"Chawal": 2}, listed())
    reply = speak(page, "jo bola padh ke sunao")
    check("read back: list plus pending", "Chawal 2 kg" in reply and "Abhi add nahi hua: Tamatar 50 kg" in reply, reply)
    check("reading keeps the question open", page.evaluate("document.body.dataset.state") == "ask")
    speak(page, "jo bola wo karo")
    check("proceed saves the amount that was said", listed() == {"Chawal": 2, "Tamatar": 50}, listed())

    fresh(page)
    reply_with("add", [("Pyaaz", 5), ("Chawal", 2)], confidence=0.4, reply="Kya main ye add karun?")
    speak(page, "ye sab dekh lo")
    check("an unsure result saves nothing yet", listed() == {})
    speak(page, "sab add kar do")
    check("but is kept, and added when told", listed() == {"Pyaaz": 5, "Chawal": 2}, listed())

    fresh(page)
    reply_with("add", [("Tamatar", 5)])
    expect(page, "5 kilo tamatar kal tak", "Tamatar 5 kg add ho gaya.")
    page.unroute("**/api/parse")

    # without the model: the on-device parser
    fresh(page)
    speak(page, FULL)
    check("offline: the full example", listed() == SEVEN, listed())
    fresh(page)
    expect(page, "5 kilo tamatar kal tak", "Tamatar 5 kg, kal tak. Add ho gaya.")
    fresh(page)
    speak(page, "moong aur arhar dono 2 kg")
    check("offline: dono", listed() == {"Moong Dal": 2, "Toor Dal": 2}, listed())


def screens(page):
    """The new design: Home, listening and sending an order by tap."""
    fresh(page)
    go(page, "list")
    check("empty home", page.inner_text("#headline") == "List khali hai")
    expect(page, "Add 5 kg tomato by Friday", "Add ho gaya.")
    expect(page, "paneer 2 kg add karo", "Paneer 2 kg add ho gaya.")
    check("understood card shows what was added", "Paneer" in page.inner_text("#understood") and "2 kg" in page.inner_text("#understood"))
    shot(page, "n2-listening")
    page.click("#again")
    names = [e["name"] for e in page.evaluate(STORE)["list"]]
    check("'Phir se' takes back the last sentence only", names == ["Tamatar"], names)
    speak(page, "paneer 3 kg add karo")
    check("no small tap targets, listening", not small_targets(page), small_targets(page))
    speak(page, "lehsun add karo")
    page.click("#done")
    check("done goes home", screen(page) == "list")
    check("headline counts what to order", page.inner_text("#headline") == "3 cheezein order karni hain", page.inner_text("#headline"))
    text = page.inner_text("#list")
    check("cards are bilingual with need and tag", "Tamatar · Tomato" in text and "5 kg chahiye" in text and "qty baaki" in text, text)
    check("no money anywhere", not re.search("₹|UPI|Udhaar|Total", page.inner_text("body")))
    check("no small tap targets, home", not small_targets(page), small_targets(page))
    shot(page, "n1-home")
    page.screenshot(path=SHOTS / "n1-home-view.png")
    go(page, "orders")
    check("one draft per supplier", page.locator("#drafts .draft").count() == 2, page.inner_text("#drafts"))
    check("quantity-less item is named, not ordered", "Lehsun ki quantity baaki" in page.inner_text("#drafts"))
    first = page.locator("#drafts .draft").first
    check("preview shows the message", "Fresh Mandi" in first.locator(".preview").inner_text())
    first.locator("text=Badlo").click()
    page.locator("#drafts .draft >> text=Sharma Traders").click()
    check("supplier changed", "Sharma Traders" in page.locator("#drafts .draft").first.inner_text())
    check("no small tap targets, order", not small_targets(page), small_targets(page))
    shot(page, "n3-order")
    check("nothing sent before the tap", page.evaluate(STORE)["orders"] == [])
    send = page.locator("#drafts a.send").first
    check("send opens WhatsApp with the message", send.get_attribute("href").startswith("https://wa.me/910000000000?text="))
    with page.expect_popup() as popup:
        send.click()
    popup.value.close()
    page.wait_for_function(STORE + ".orders.length === 1")
    saved = page.evaluate(STORE)
    check("the tap records one sent order", saved["orders"][0]["status"] == "sent" and page.locator("#drafts .draft").count() == 1, saved["orders"])
    speak(page, "list order karo")
    expect(page, "haan", "order taiyaar")
    go(page, "orders")
    check("an order waiting to be sent is not drafted twice", page.locator("#drafts a.send").count() == 0, page.inner_text("#drafts"))
    go(page, "list")
    page.click("#language")
    check("language pill offers four", page.locator("#sheet [data-language]").count() == 4)
    page.click("#sheet [data-language='hi']")
    page.wait_for_function("document.documentElement.lang === 'hi'")
    page.wait_for_function("document.getElementById('headline').textContent !== ''")
    shot(page, "n4-home-hi")


SHOTS.mkdir(parents=True, exist_ok=True)
database = subprocess.Popen(["node", "test/fake-supabase.js"], cwd=ROOT, env=dict(os.environ, PORT="3499"))
good = server(3411)
try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = phone(browser, 3411)
        demo(page)
        other_flows(page)
        answers(page)
        model_replies(page)
        voice_out(phone(browser, 3411))
        onboarding(page)
        chat(phone(browser, 3411))
        batches(phone(browser, 3411))
        rush(phone(browser, 3411))
        next_steps(phone(browser, 3411))
        login(browser)
        languages(phone(browser, 3411))
        tracking(phone(browser, 3411))
        categories(phone(browser, 3411))
        screens(phone(browser, 3411))
        browser.close()
finally:
    good.kill()
    database.kill()

check("no browser errors", not errors, errors)
print(f"\n{len(failures)} failed")
sys.exit(1 if failures else 0)
