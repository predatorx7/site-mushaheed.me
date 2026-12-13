---
title: "Heavy work in hidden WebViews: pools, health checks and recovery in a Flutter SDK"
publish_date: 2026-11-19T09:00:00
summary: "How Reclaim's Flutter SDK runs a JavaScript protocol client in hidden WebViews while the user logs in through a visible one: handing heavy cryptography to native code, keeping fewer WebViews alive, detecting stuck ones, replacing them before use, surviving the OS killing a renderer, and telling the user when nothing is happening."
tags: ["flutter", "webview", "mobile", "reliability", "android", "ios"]
---

_Part 1 of **Keeping a heavy Flutter SDK fast and alive**:_

1. **Heavy work in hidden WebViews: pools, health checks and recovery** (this post)
2. [Avoiding out-of-memory kills and ANRs: loading circuits on demand](/blog/11_avoiding-oom-and-anr-in-flutter-sdk)
3. [javascript_flutter: running JavaScript in Flutter without a WebView](/blog/12_running-javascript-in-flutter-without-a-webview)

---

**In short**

- **Problem:** Our protocol client runs in hidden WebViews, and WebViews can hang or die without warning.
- **Approach:** A small pool, health checks, an age limit, rebuilding when the renderer dies, and a watchdog.
- **Lesson:** Assume background WebViews will fail, and make recovery automatic.

## Why this series

A verification in our SDK does some of the heaviest work a phone app can do: a
visible website, a protocol client running in the background, and
zero-knowledge proofs, all at the same time. And it does it as a guest inside
someone else's app, on whatever phone their users have. When it goes wrong, the
customer's app is the one that freezes or crashes.

If words like *attestor*, *circuit* or *TEE* are new to you, there's a short
[plain-words guide with analogies](/blog/5_calling-go-from-dart-with-ffi#the-cryptography-in-plain-words)
in another series.

This series is about doing that work without the user or the host app paying
for it:

1. **Hidden WebViews** (this post). Running the protocol client in background
   WebViews, and keeping them healthy: pools, health checks and recovery when
   one dies.
2. **Avoiding out-of-memory kills and ANRs.** Loading proving circuits only when
   a verification needs them, at moments the user won't notice, plus caching and
   the surprising cost of logging.
3. **javascript_flutter.** Asking whether the protocol client needs a WebView at
   all, and the open-source plugin I wrote to run JavaScript without one.

Reclaim's in-app SDK lets an app verify something about a user's account on a
website, such as their order history or their rating as a seller, without the
app seeing their password or the rest of the page. During a verification, two
very different things happen on the phone at the same time:

- **In front:** the user logs in to the website in a normal, visible WebView.
- **Behind it:** a protocol client talks to Reclaim's attestor servers and builds
  zero-knowledge proofs of the parts of the page being verified.

In what we call **proxy mode**, that protocol client is `attestor-core`, a
TypeScript library. We run it inside **hidden (headless) WebViews**, so the same
code runs on the web and in our mobile SDKs.

That gives us a phone running one visible WebView, one or more invisible
WebViews and heavy cryptography, all while the user is typing a password. This
post is about how we keep that fast, and how we recover when something gets
stuck. The [next post](/blog/11_avoiding-oom-and-anr-in-flutter-sdk) is about
memory.

![The visible login WebView sends page events to the Dart controller, which sends requests to two hidden WebViews; they ask a native Go prover to build proofs](/images/blog/hidden-webviews.svg)

## 1. Don't do the heaviest work in JavaScript

Building a zero-knowledge proof is the most expensive step. Doing it in a
WebView's JavaScript engine is slow and uses a lot of memory, in a process the
OS may decide to kill.

So the hidden WebView doesn't prove anything itself. When attestor-core needs a
proof, it sends a message to Dart. Dart checks the function name against a short
allow-list, runs the proof in native Go code on a background isolate, and posts
the result back:

```dart
final result = await opr.compute(fnName, args, addPerformanceReport);
await postMessage(RpcResponse(id: id, type: '${type}Done', response: json.decode(result)));
```

The WebView stays a lightweight coordinator. The heavy maths runs in compiled
code, off the UI thread. How that native side works is its own series:
[Running Go inside Flutter apps](/blog/5_calling-go-from-dart-with-ffi).

## 2. Ask the OS to keep the hidden renderer alive

On Android, the system lowers the priority of WebView renderers that aren't
visible, and a low-priority renderer is the first thing killed under memory
pressure. Our hidden WebViews are never visible, by design. So we tell Android
they matter:

```dart
final settings = InAppWebViewSettings(
  useHybridComposition: false,
  rendererPriorityPolicy: RendererPriorityPolicy(
    waivedWhenNotVisible: false,
    rendererRequestedPriority: RendererPriority.RENDERER_PRIORITY_IMPORTANT,
  ),
);
```

`waivedWhenNotVisible: false` means "keep this priority even when nobody can see
me". It doesn't make the renderer unkillable (nothing does), but it stops it
being the first in line.

### What priority doesn't fix: hidden pages get slow timers

Keeping the renderer alive isn't the same as keeping it fast. Android's WebView
is built on Chromium, and to Chromium a WebView nobody can see is a **hidden
page**. Hidden pages get their JavaScript timers throttled, to save battery.
The Chrome team describes the rules in
[Heavy throttling of chained JS timers beginning in Chrome 88](https://developer.chrome.com/blog/timer-throttling-in-chrome-88):

- **As soon as a page is hidden**, its timers are checked at most **once per
  second**. A `setTimeout` of 50 ms may fire up to a second late.
- **After five minutes hidden**, "chained" timers are checked only **once per
  minute**. A chained timer is one set from inside another timer's callback,
  such as a polling loop or a `setInterval`. This stage applies when the chain
  is at least five timers long, the page has been silent for 30 seconds, and it
  isn't using WebRTC.

That matters, because JavaScript leans on timers for retries, timeouts and
keep-alive messages, and our protocol client is no exception. In practice we
saw it: a hidden WebView left alone for three to five minutes became very slow,
or seemed to stop entirely, even though its renderer was alive.

Renderer priority doesn't change any of this. It decides which process Android
keeps; timer throttling happens inside the page. One more thing to watch out
for: Android's `WebView.pauseTimers()` pauses JavaScript timers for **every**
WebView in the app. If the host app calls it, for example when it goes to the
background, it pauses ours too.

The Chrome team's advice is to rely on events (WebSockets, observers, push
messages) instead of polling with timers. We can't rewrite every library we
depend on, so the health checks in section 4 do the rest: a client is retired
before it reaches the five-minute mark, and a client that has become slow is
caught and replaced.

I'm describing what Chrome documents and what we saw on real phones. The exact
behaviour can change between WebView versions (desktop Chrome, for example, has
proposed starting the heavier stage after just 10 seconds for some pages), so
don't build on the five minutes.

## 3. Use as few WebViews as possible

Every WebView is a full browser engine in memory. Our first design kept a pool
of up to **six** attestor WebViews, so requests never had to wait for one. On
real phones, that was too much next to the user's own WebView.

Over a few releases we brought it down:

| When | Hidden WebViews | Why |
|---|---|---|
| Early 2025 | Pool of up to 6 | Never wait for a client |
| July 2025 | 3, plus 1 dedicated to data extraction | Quick extraction calls were getting stuck behind long proof runs |
| July 2025 | One pool of 1 for proofs, one pool of 1 for extraction | Fewer engines in memory, and each pool runs one job at a time |

The split matters. Extracting a value from a page (with JSONPath or XPath) is
quick and happens often. Creating a claim is slow. With separate clients, a
two-minute proof never blocks a half-second extraction.

Both pools use a small generic class I wrote, `ReusableResourcePool`. It hands
out an idle resource or creates one, limits how many jobs run at once, and checks
a resource's health both when it's handed out and when it comes back:

```dart
final r = _availableResource.removeAt(0);
if (getResourceAge(r) >= ageLimit) {
  _disposeResource(r);
  return _createResource();
}
if (isResourceFaulty(r)) {
  _disposeResource(r);
  return _createResource();
}
return r;
```

When a resource is returned and the pool already holds its limit of idle ones,
the extra one is disposed. That cap is what keeps the number of live WebViews
bounded.

## 4. Assume a WebView can get stuck

The hardest bugs weren't crashes. They were silence: a call into the hidden
WebView that never returned, and a verification spinner that never ended.

Our first fixes were blunt. In mid-2025, while we tracked this down, we put a
global lock with a short delay around extraction calls, because the WebView
plugin could get stuck when it received many calls at nearly the same moment.
It helped, but it was a workaround. We replaced it with three proper checks.

**A liveness check before every call.** Before sending a real request, Dart asks
the WebView to evaluate the smallest possible script and expects `1` back,
within five seconds:

```dart
Future<bool> evaluateIsWebviewReady() async {
  await ensureReady().timeout(const Duration(seconds: 5));
  final response = await controller
      .evaluateJavascript(source: '(() => { return 0 + 1; })()')
      .timeout(const Duration(seconds: 5));
  return response == 1 || response.toString() == '1';
}
```

If the check fails, we retry with backoff before giving up on that client.

**Timeouts that count against the client.** Every call through the pool has a
timeout: 60 seconds for extraction, and a remotely configurable limit for claim
creation. A timeout marks the client as "not responding". A success resets the
count. After more than six timeouts, the client is **faulty**, and the pool
replaces it the next time it's handed out or returned.

```dart
bool get isFaulty => notRespondingCount > 6;
```

**An age limit.** A WebView that has been alive for a long time is more likely to
be in a bad state: leaked listeners, a page that failed in the background, a
renderer the OS has deprioritised. So any client older than **three minutes** is
replaced before it's used. That also keeps every client well clear of the
five-minute point where Chromium starts checking a hidden page's chained timers
only once a minute (see section 2). A fresh hidden WebView costs a second or two to start;
a stuck one costs the whole verification.

Together these turned "the spinner never stops" into "one slow request, then a
fresh client".

## 5. Expect the OS to kill the renderer

Sometimes Android kills a WebView's renderer process outright, usually under
memory pressure. The WebView object still exists in Dart, but there's nothing
behind it. We handle that event and rebuild the renderer inside the same client
object, so callers never hold a dead reference:

```dart
onRenderProcessGone: (controller, details) {
  log.severe('webview renderer gone', details);
  _subscriptions.clear();
  _innerWebView.dispose();
  _webviewLoadCompleter.completeError(AttestorClientGoneException('render process gone. $details'));
  _webviewLoadCompleter = Completer<void>();
  _buildWebViewForAttestor(isInspectable: isInspectable);
},
```

Anything waiting on the old renderer fails with a clear error. Anything that
comes after gets the new one.

## 6. Tell the user when nothing is happening

Even with all of the above, a verification can stall for reasons outside our
code: a site that changed, a slow network, a login the user abandoned. A
spinner with no end is the worst experience, so the SDK has a watchdog.

Every 10 seconds it compares the time of the last **activity** with a limit
(three minutes by default, adjustable remotely). Activity means anything that
shows progress:

- a message from the website's page scripts;
- a proof starting or finishing;
- the user moving from the login page to a logged-in page.

If the limit passes with no activity, the SDK shows a clear error screen instead
of spinning. Any later activity clears it. The watchdog stays quiet when a long
wait is expected, for example when a provider is known to produce many claims.

## 7. One verification at a time

If a host app starts a second verification while one is open, the SDK cancels
the first. Cancelling closes its screen, fails every pending request to the
hidden WebViews with a "cancelled" error, and closes any connections they had
open. Two verifications never compete for the same WebViews and memory.

## 8. Start late, not early

Our first design **pre-warmed** WebViews as soon as the SDK was created, and
started the next one after each use, so a client was always ready. That's great
for speed and bad for memory, especially when the user hasn't even opened the
login page yet.

We switched to **lazy initialization** by default (a compile-time flag lets a
host app choose eager startup). Today, one claim client starts warming once a
verification session is set up, while the user is still on the login page. By
the time a proof is needed, it's usually ready, and nothing was started for
users who never got that far.

## What I'd take from this

- **Keep WebViews as coordinators.** Move heavy computation to native code on a
  background thread.
- **Fewer, separated WebViews beat a big pool.** Split quick and slow work so one
  never blocks the other.
- **Design for silence, not just crashes.** Liveness checks, timeouts that count
  against the client, and an age limit catch the stuck cases that crash
  reporting never sees.
- **Replace instead of repairing.** A fresh hidden WebView is cheap compared with
  a stuck verification.
- **Always give the user a way out.** A watchdog on real progress beats an
  endless spinner.

Proxy mode isn't the only mode anymore: our TEE mode runs the protocol natively
with no hidden WebViews at all, and providers that need certain features always
use it. But everything above still runs on phones every day, and it's where
most of these lessons came from.

Next: [avoiding out-of-memory kills and ANRs](/blog/11_avoiding-oom-and-anr-in-flutter-sdk),
including how we load proving circuits only when a verification needs them.
