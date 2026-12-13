---
title: "javascript_flutter: running JavaScript in Flutter without a WebView"
publish_date: 2026-12-03T09:00:00
summary: "Why I wrote and published javascript_flutter, a Flutter plugin that runs JavaScript on the phone's built-in engines (Android's JavaScriptSandbox and Apple's JavaScriptCore) instead of a hidden WebView, how it works on each platform, the design decisions behind it, and how we tried it as a WebView replacement inside Reclaim's SDK."
tags: ["flutter", "javascript", "android", "ios", "open-source", "plugin"]
---

_Part 3 of **Keeping a heavy Flutter SDK fast and alive** ([why this series](/blog/10_managing-hidden-webviews-in-flutter#why-this-series)):_

1. [Heavy work in hidden WebViews: pools, health checks and recovery](/blog/10_managing-hidden-webviews-in-flutter)
2. [Avoiding out-of-memory kills and ANRs: loading circuits on demand](/blog/11_avoiding-oom-and-anr-in-flutter-sdk)
3. **javascript_flutter: running JavaScript in Flutter without a WebView** (this post)

---

**In short**

- **Problem:** A WebView is a whole browser, just to run some JavaScript.
- **Approach:** javascript_flutter, an open-source plugin that runs JavaScript on the phone's built-in engines.
- **Lesson:** Separate the transport from the protocol, so you can swap one without the other.

In [part 1](/blog/10_managing-hidden-webviews-in-flutter) our SDK runs a
JavaScript protocol client inside **hidden WebViews**. It works, but a WebView is
a whole browser: a renderer process, a DOM, a page to load, and a lot of memory
for code that never draws a single pixel.

What we actually needed was smaller: **a place to run JavaScript**, and a way to
send messages in and out. So I wrote a Flutter plugin for exactly that, and
published it as open source:
[javascript_flutter](https://pub.dev/packages/javascript_flutter)
([GitHub](https://github.com/predatorx7/javascript_flutter)).

```dart
final js = await JavaScript.createNew();
final result = await js.runJavaScriptReturningResult('JSON.stringify({ sum: 1 + 2 })');
print(jsonDecode(result as String)); // {sum: 3}
```

## Don't ship an engine: use the one the phone already has

The obvious way to run JavaScript in an app is to bundle an engine like QuickJS
or V8. That costs app size, and you become responsible for that engine's
updates.

Both platforms already ship a JavaScript engine that apps can use without a
WebView:

- **Android:** Jetpack's
  [JavaScript Engine](https://developer.android.com/reference/kotlin/androidx/javascriptengine/package-summary)
  library (`JavaScriptSandbox`), which runs JavaScript in the system WebView's
  V8, in a separate sandboxed process, with no browser around it.
- **iOS and macOS:** Apple's
  [JavaScriptCore](https://developer.apple.com/documentation/javascriptcore)
  framework (`JSContext`), the engine behind Safari.

Because the plugin uses what's already on the device, it adds about 0.1 MB to an
Android app and about 0.55 MB on iOS and macOS. The engines are also updated with
the OS, not with your app.

## The shape of the plugin

It's a **federated plugin**, the standard structure for Flutter plugins with
platform-specific code:

| Package | What it does |
|---|---|
| `javascript_flutter` | The API app developers use |
| `javascript_platform_interface` | The contract each platform implements |
| `javascript_android` | Android, on Jetpack JavaScript Engine. Dart talks to Kotlin through APIs generated with [pigeon](https://pub.dev/packages/pigeon) |
| `javascript_darwin` | iOS and macOS, on JavaScriptCore, called directly from Dart with FFI. Builds on the bindings from [flutter_js](https://pub.dev/packages/flutter_js) and [flutter_jscore](https://pub.dev/packages/flutter_jscore), with improvements |

The two platforms are very different underneath, so most of the work was making
them behave the same from Dart.

## What it gives you

**Many isolated environments.** Each `JavaScript.createNew()` gets its own
environment: on Android a `JavaScriptIsolate`, on iOS a `JSContext`. They don't
share globals, and they're cheap compared with WebViews, so you can run several
scripts side by side.

**Channels: JavaScript can call Dart and await the answer.** You register a named
channel in Dart. JavaScript calls `sendMessage(name, message)` and gets a
`Promise` that resolves with Dart's reply:

```dart
await js.addJavaScriptChannel(JavaScriptChannelParams(
  name: 'Sum',
  onMessageReceived: (message) {
    final data = jsonDecode(message.message!);
    return JavaScriptReply(message: jsonEncode(data['a'] + data['b']));
  },
));
```

```js
const total = await sendMessage('Sum', JSON.stringify({ a: 1, b: 2 })); // "3"
```

**The basics a sandbox lacks.** A bare engine has no `setTimeout`, and a lot of
real JavaScript depends on it. The plugin provides one: the JavaScript side
stores the callback and sends a message over a built-in channel, and Dart fires
it after the delay.

**Large scripts from a file.** Our protocol client is several megabytes.
Passing that through a platform channel as one string is slow and can hit size
limits, so `runJavaScriptFromFileReturningResult(path)` loads a script straight
from a file.

**Health you can check.** The OS can terminate a JavaScript sandbox, for example
under memory pressure. The plugin listens for that and exposes it, so callers can
replace a dead environment instead of sending it work:

```dart
if (!js.isFunctional) {
  log.warning('JavaScript environment died', js.unavailableReason);
}
```

## Inside the Android side

Jetpack's JavaScript Engine has a few properties that shaped the design:

- **One sandbox, many isolates.** The app connects to one `JavaScriptSandbox`
  (a separate process) and creates an isolate per environment. The plugin
  connects once and shares it.
- **Feature detection, not version checks.** What the sandbox can do depends on
  the WebView version installed on the phone. The plugin checks each feature it
  needs at runtime: returning promises, console messages, a configurable heap
  size, large evaluations without the IPC size limit. When heap sizing is
  supported, it lets the system choose the heap size automatically.
- **Two-way messaging over message ports.** Calls into JavaScript go through
  `evaluateJavaScriptAsync`. Messages out of JavaScript (channels, `setTimeout`,
  console logs) go through a message port, with an older fallback for WebViews
  that don't support ports.

It needs Android 8.0 (API 26) or newer, and a system WebView recent enough to
support the sandbox.

## A design decision: string in, string out

The hardest bugs in a cross-platform plugin come from the platforms quietly
disagreeing. Ours was return values.

Android's `evaluateJavaScriptAsync` only returns strings. Anything else (a
number, an object, `undefined`) comes back as an empty string. JavaScriptCore,
on the other hand, can hand back typed values. Earlier versions of the plugin
tried to smooth this over: Android auto-decoded strings that looked like JSON,
and iOS converted values with its own rules. The result was that the same script
could return an `int` on one platform and a `String` on the other.

Version 1.3.0 settled it with one rule for every platform:

- The script's result must be a **JavaScript string**, and Dart gets it back
  exactly as is. No decoding, no type detection.
- Anything that isn't a string becomes `''`, on every platform.
- Promises are awaited. Rejections and thrown errors become a Dart exception
  with the JavaScript error message.

If you want structured data, end your script with `JSON.stringify(...)` and call
`jsonDecode` in Dart. It's one extra line, and in exchange the same script now
behaves the same way everywhere. Where the platforms can't be made identical, a
simple, strict rule beats a clever one.

## Trying it inside Reclaim's SDK

In September 2025 I tried javascript_flutter as a replacement for the hidden
WebViews in our SDK's proxy mode
([part 1](/blog/10_managing-hidden-webviews-in-flutter)). The new client,
`AttestorJsRuntimeClient`, did what the WebView client did, without a browser:

1. Download the protocol client's JavaScript bundle to the app's cache.
2. Create a JavaScript environment and install a small script that forwards
   `console` output to Dart.
3. Register one channel for all messages from the protocol client.
4. Run the bundle **from the file**, then start its RPC layer.

One difference made the design interesting: **a JavaScript sandbox has no
network**. There's no `WebSocket`, no `fetch`. But our protocol client talks to
our attestor servers over WebSockets. So Dart opens the sockets on the script's
behalf. The script sends `connectWs`, `sendWsMessage` and `disconnectWs` messages
over the channel. Dart owns the real `WebSocket` and posts every incoming frame
back into the environment. To the protocol client, it looks like a socket.

![The protocol client runs in a JavaScript sandbox with no DOM or network; it talks to a Dart operator over a channel; Dart holds the WebSocket to the attestor server and sends proofs to the native Go prover](/images/blog/js-runtime-sockets.svg)

To make this possible, the same pull request split our attestor client into two
layers:

- **A transport**: how messages get into and out of the JavaScript (a WebView, or
  a JavaScript environment).
- **A shared operator** that understands the protocol: proof requests handed to
  native code, socket proxying, console logs, errors.

Both clients share the operator. The health checks from part 1 also carried over:
a JavaScript client counts as faulty if it stops responding, or if the plugin
reports its environment is no longer functional, and the pool replaces it.

The JavaScript runtime client itself was kept in the codebase as an archived
file, not built into the SDK, and the WebView client remained the one we ship. The split into transport and operator
stayed, and it's what the WebView client is built on today.

## What I'd take from this

- **If you don't need a page, you don't need a WebView.** For running scripts,
  the engine alone is much lighter.
- **Use the platform's engine when you can.** Smaller apps, and security
  updates arrive with the OS.
- **Detect features at runtime.** On Android, what a sandbox supports depends on
  the WebView version on that phone, not on your app.
- **Pick one strict rule where platforms disagree**, and document it with the
  migration path.
- **Separate transport from protocol.** It let us try a whole new runtime by
  writing only the transport.

The plugin is MIT-licensed and on
[pub.dev](https://pub.dev/packages/javascript_flutter). Issues and pull requests
are welcome on [GitHub](https://github.com/predatorx7/javascript_flutter).
