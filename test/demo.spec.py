"""End-to-end run of StockBol in a mobile browser, with no API keys (on-device parser, mock sending).

    python3 test/demo.spec.py
"""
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


def server(port, mock):
    env = dict(os.environ, PORT=str(port), SEND_MOCK=mock, ANTHROPIC_API_KEY="", DEMO_SUPPLIER_NUMBER="+910000000000",
               TWILIO_ACCOUNT_SID="", TWILIO_AUTH_TOKEN="")
    process = subprocess.Popen(["node", "dev-server.js"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            urllib.request.urlopen(f"http://localhost:{port}/", timeout=1)
            return process
        except OSError:
            time.sleep(0.1)
    process.kill()
    sys.exit("server did not start")


def phone(browser, port):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    page.on("pageerror", lambda e: errors.append(str(e)))
    # A 503 from /api/parse is expected without a key.
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "503" not in m.text else None)
    page.goto(f"http://localhost:{port}/")
    page.wait_for_selector("#box:not([disabled])")
    return page


def speak(page, text):
    """Type like dictation does, then wait for the 1.5 s auto-submit and the reply."""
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
    page.wait_for_selector("#box:not([disabled])")


def demo(page):
    started = time.time()
    expect(page, "Add 5 kg tomato by Friday", "Tamatar 5 kg, Friday tak. Add ho gaya.")
    check("box is cleared after submit", page.input_value("#box") == "")
    check("transcript stays on screen", "Add 5 kg tomato by Friday" in page.inner_text("#transcript"))
    expect(page, "Paneer khatam ho raha hai", "Kitna chahiye?")
    expect(page, "2 kg", "Paneer 2 kg add ho gaya.")
    expect(page, "Ab list order karo",
           "List mein 2 cheezein hain. Tamatar 5 kg, Fresh Mandi se, 225 rupaye. Paneer 2 kg, Gupta Dairy se, 560 rupaye. Kul 785. UPI ya udhaar?")
    page.screenshot(path=SHOTS / "1-order-list.png")
    pay = page.locator("#actions .row").bounding_box()
    check("UPI / Udhaar buttons visible without scrolling", pay["y"] + pay["height"] <= page.locator("nav").bounding_box()["y"], pay)
    expect(page, "UPI", "Order karun?")
    expect(page, "Haan", "2 order bhej diye.")
    check("UPI QR per supplier", page.locator(".qr svg").count() == 2)
    page.screenshot(path=SHOTS / "2-sent.png", full_page=True)
    speak(page, "Orders dikhao")
    check("voice opens Orders", page.is_visible('[data-view="orders"]'))
    check("2 orders shown", page.locator("#orders .order").count() == 2)
    text = page.inner_text("#orders")
    check("orders show Sent and UPI", text.count("Sent") == 2 and text.count("UPI") >= 2, text)
    page.screenshot(path=SHOTS / "3-orders.png", full_page=True)
    page.click('[data-tab="bolo"]')
    expect(page, "Clinic mode", "Clinic mode on.")
    expect(page, "Paracetamol 500 mg, 10 strips add karo", "Paracetamol 500 mg, 10 strips. Sahi hai?")
    stored = page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1')).list.map(e => e.name)")
    check("clinic item not saved before haan", "Paracetamol" not in stored, stored)
    page.screenshot(path=SHOTS / "4-clinic.png", full_page=True)
    expect(page, "Haan", "Paracetamol 500 mg, 10 strips add ho gaya.")
    seconds = time.time() - started
    check(f"demo path under 60 s ({seconds:.1f} s)", seconds < 60)
    page.click('[data-tab="list"]')
    check("List shows paracetamol", "Paracetamol 500 mg" in page.inner_text("#list"))
    page.screenshot(path=SHOTS / "5-list.png", full_page=True)
    page.click('[data-tab="history"]')
    check("History has actions", page.locator("#history .event").count() >= 6)
    page.screenshot(path=SHOTS / "6-history.png", full_page=True)
    page.reload()
    page.wait_for_selector("#box:not([disabled])")
    check("data survives reload", page.locator("#orders .order").count() == 2)


def other_flows(page):
    fresh(page)
    expect(page, "Add 5 kg tomato", "Tamatar 5 kg add ho gaya.")
    expect(page, "tamatar 3 kg aur", "Tamatar ab 8 kg.")
    expect(page, "Kya kam hai?", "List mein 1 cheez hai. Tamatar 8 kg.")
    expect(page, "asdf qwerty", "Samajh nahi aaya, phir se boliye.")
    expect(page, "...", "Samajh nahi aaya, phir se boliye.")
    expect(page, "gobi chahiye", "Yeh kya hai? Naam dobara boliye.")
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
    expect(page, "५०० ग्राम पनीर जोड़ो", "पनीर अब 5.5")

    fresh(page)
    speak(page, "Add 5 kg tomato")
    expect(page, "Tomato abhi chahiye", "3 supplier mile. Kaunsa?")
    check("3 supplier cards", page.locator(".supplier").count() == 3)
    page.screenshot(path=SHOTS / "7-suppliers.png", full_page=True)
    expect(page, "Sharma Traders", "Sharma Traders, tamatar 5 kg, 250 rupaye. UPI ya udhaar?")
    expect(page, "udhaar", "Order karun?")
    expect(page, "theek hai", "Order karun? Haan ya nahi.")
    expect(page, "ok", "Order karun? Haan ya nahi.")
    check("nothing sent without haan", page.locator("#orders .order").count() == 0)
    expect(page, "haan", "1 order bhej diya.")
    check("udhaar ledger row", "Udhaar khata" in page.inner_text("#orders") and "250" in page.inner_text(".ledger"))
    expect(page, "Tomato aa gaya", "Tamatar aa gaya, list se hata diya.")
    check("order marked Received", "Received" in page.inner_text("#orders"))

    fresh(page)
    speak(page, "Add 5 kg tomato")
    speak(page, "Tomato abhi chahiye")
    expect(page, "sabse sasta", "Fresh Mandi, tamatar 5 kg, 225 rupaye.")
    expect(page, "udhaar", "Yeh udhaar nahi dete. UPI karun?")
    expect(page, "haan", "Order karun?")
    expect(page, "cancel", "Theek hai, cancel kar diya.")
    expect(page, "haan", "Samajh nahi aaya")
    check("cancel sends nothing", page.locator("#orders .order").count() == 0)
    speak(page, "Tomato abhi chahiye")
    expect(page, "doosra wala", "Sharma Traders, tamatar 5 kg, 250 rupaye.")
    speak(page, "nahi")

    speak(page, "Add 2 kg paneer")
    speak(page, "Ab list order karo")
    reply = expect(page, "Tamatar Sharma se", "Tamatar 5 kg, Sharma Traders se, 250 rupaye. Naya total 810.")
    check("swap asks for payment", "UPI ya udhaar?" in reply, reply)
    expect(page, "udhaar", "Gupta Dairy udhaar nahi dete. UPI karun?")
    expect(page, "Paneer Shree Dairy se", "Naya total 850.")
    expect(page, "udhaar", "Order karun?")
    expect(page, "haan", "2 order bhej diye.")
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
    expect(page, "haan", "3 supplier mile. Kaunsa?")


def answers(page):
    fresh(page)
    speak(page, "paneer khatam ho raha hai")
    expect(page, "gobi do kilo", "Samajh nahi aaya")
    expect(page, "arre bhai do kilo daal do", "Paneer 2 kg add ho gaya.")


def model_replies(page):
    """The app must stay safe whatever the language model returns."""
    fresh(page)
    answer = {}
    page.route("**/api/parse", lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps(answer)))

    def model(intent, items=(), confidence=0.95, **extra):
        answer.clear()
        answer.update(dict(intent=intent, items=list(items), confidence=confidence, reply="", supplier=None, payment=None,
                           tab=None, mode=None, clarify=None), **extra)

    def one(name, qty=None, unit=None, strength=None):
        return dict(name=name, qty=qty, unit=unit, strength=strength, needed_by=None)

    stored = "JSON.parse(localStorage.getItem('stockbol.v1')).list.length"
    model("add", [one("Tamatar", 5, "kg")], 0.5, reply="Tamatar chahiye?")
    expect(page, "tamatar shayad", "Tamatar chahiye?")
    check("low confidence saves nothing", page.evaluate(stored) == 0)
    model("add", [one("Tamatar")], 0.6, clarify={"type": "qty", "options": ["5", "50"]})
    expect(page, "paach kilo tamatar", "5 kg ya 50 kg?")
    model("add", [one("gobi", 2, "kg")])
    expect(page, "gobi do kilo", "Yeh kya hai?")
    model("add", [one("tomato", 5, "kg")])
    expect(page, "tamatar paanch kilo daal dena", "Tamatar 5 kg add ho gaya.")
    model("order_list")
    speak(page, "sab mangwa lo bhai")
    expect(page, "UPI", "Order karun?")
    model("confirm")
    expect(page, "theek lag raha hai bhejna chahiye", "Haan ya nahi")
    check("model confirm never sends", page.locator("#orders .order").count() == 0)
    page.unroute("**/api/parse")


def failed_send(page):
    speak(page, "Add 5 kg tomato")
    speak(page, "list order karo")
    speak(page, "UPI")
    expect(page, "haan", "Message nahi gaya.")
    link = page.locator("#actions a.button").first
    check("wa.me backup link", re.match(r"https://wa\.me/910000000000\?text=", link.get_attribute("href") or "") is not None,
          link.get_attribute("href"))
    check("failed order shows Nahi gaya", "Nahi gaya" in page.inner_text("#orders .order") if page.is_visible("#orders") else
          "Nahi gaya" in page.evaluate("document.getElementById('orders').textContent"))
    check("failed order not marked ordered", page.evaluate("JSON.parse(localStorage.getItem('stockbol.v1')).list[0].orderedQty") == 0)
    page.screenshot(path=SHOTS / "8-failed.png", full_page=True)


SHOTS.mkdir(parents=True, exist_ok=True)
good, bad = server(3411, "1"), server(3412, "fail")
try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = phone(browser, 3411)
        demo(page)
        other_flows(page)
        answers(page)
        model_replies(page)
        failed_send(phone(browser, 3412))
        browser.close()
finally:
    good.kill()
    bad.kill()

check("no browser errors", not errors, errors)
print(f"\n{len(failures)} failed")
sys.exit(1 if failures else 0)
