---
title: "Avoiding out-of-memory kills and ANRs in a Flutter SDK: loading circuits on demand"
publish_date: 2026-11-26T09:00:00
summary: "How Reclaim's Flutter SDK keeps memory and the UI thread under control while building zero-knowledge proofs on phones: loading proving circuits only when a verification needs them, timing that loading around the user, caching downloads per platform, and the surprising amount of memory and UI time that logging was costing us."
tags: ["flutter", "performance", "memory", "mobile", "android", "ios"]
---

_Part 2 of **Keeping a heavy Flutter SDK fast and alive** ([why this series](/blog/10_managing-hidden-webviews-in-flutter#why-this-series)):_

1. [Heavy work in hidden WebViews: pools, health checks and recovery](/blog/10_managing-hidden-webviews-in-flutter)
2. **Avoiding out-of-memory kills and ANRs: loading circuits on demand** (this post)
3. [javascript_flutter: running JavaScript in Flutter without a WebView](/blog/12_running-javascript-in-flutter-without-a-webview)

---

**In short**

- **Problem:** Our SDK runs inside other apps, often on low-end phones, and proving circuits and even logs cost memory and UI time.
- **Approach:** Load circuits only when needed, at moments the user won't notice, cache downloads well, and fix the logging.
- **Lesson:** Load less, load later, and look for costs in unexpected places.

Our SDK runs inside other companies' apps. That changes the rules: we don't own
the memory budget, the user may be on an old, low-end phone, and if we freeze
the UI or get the app killed, it's our customer's app that looks broken.

During a verification, the phone is already doing a lot:

- a visible WebView where the user logs in;
- one or two hidden WebViews running our protocol client
  ([part 1](/blog/10_managing-hidden-webviews-in-flutter));
- a Go library building zero-knowledge proofs, which needs large **proving
  keys** and **circuit files** in memory.

Two kinds of failure matter most:

- **Out-of-memory (OOM) kills.** The OS ends the app, or a WebView renderer,
  to free memory. The user sees the app vanish.
- **ANRs** ("Application Not Responding"). The UI thread is blocked long
  enough that Android offers to close the app. iOS has the same problem, under a
  different name, in its hang reports.

This post covers what we changed to avoid both.

## 1. Load proving circuits only when a verification needs them

Each kind of proof needs its own circuit. We support six: ChaCha20, AES-128 and
AES-256, each with and without OPRF (a variant used when part of the data must
be hashed instead of revealed). Each one has a proving key and a circuit file,
and they're big.

**Before**, the SDK started loading ChaCha20 as soon as the prover was created,
with a priority order for loading the rest. Simple, but it meant downloading
and holding circuits that most verifications never used, often while the app
was doing something unrelated.

**Now**, nothing loads until it's needed, and there are two ways something
becomes "needed":

1. **On demand, before a proof.** When a proof request arrives, the SDK reads
   which algorithm it uses from the request itself, and makes sure that one
   algorithm is ready before proving.
2. **Requested by the prover.** If the Go prover finds it needs an algorithm
   that isn't loaded, it asks the app for it and waits. (How Go can ask Dart for
   something and wait for the answer is covered in
   [Letting Go call back into Dart](/blog/8_letting-go-call-back-into-dart).)

Both paths go through one place that remembers a single loading task per
algorithm. If three proofs need AES-256 at once, it's loaded once and all three
wait for the same result. If loading fails, the cache entry is cleared, so the
next request tries again instead of failing forever. Simplified:

```dart
Future<bool> _initialize(ProverAlgorithmType algorithm) async {
  if (_futureCache[algorithm] == null) {
    final completer = Completer<bool>();
    _futureCache[algorithm] = completer.future; // later callers share this
    try {
      final worker = await _initAlgorithmWorker;
      await worker.executeInBackground(InitAlgorithmInput(algorithm: algorithm, ...));
      completer.complete(true);
    } catch (e, s) {
      completer.completeError(e, s);
      _futureCache[algorithm] = null; // let the next caller retry
      return completer.future;
    }
  }
  return _futureCache[algorithm]!;
}
```

## 2. Time the loading around the user

Loading only what's needed saves memory. *When* it loads decides whether the
user notices. Downloading and initialising a circuit competes with the login
page for network, CPU and memory, right when the user is trying to sign in.

So the SDK uses hints from the verification itself:

- **Let the login page go first.** After setting up the page scripts, the SDK
  waits two seconds before preparing the prover, so the website the user is
  looking at gets the network and CPU first.
- **Prepare the likely circuit early.** In proxy mode, almost every proof needs
  ChaCha20, so that one starts loading right after the page.
- **Only load OPRF circuits if this verification needs them.** The SDK checks
  the provider's configuration. If no field needs to be hashed, the OPRF circuit
  is never downloaded at all.
- **Spread the load out.** If the OPRF circuit is needed, the SDK delays it
  based on how many requests come before the hashed one (5 seconds per request,
  capped at 30 seconds). The plain requests are proved first, and the second
  circuit loads while they run, not all at once.
- **Skip circuits entirely when another method is used.** Some providers use an
  MPC-based OPRF that runs in our TEE mode and needs no circuit on the phone.
  For those, the SDK switches to TEE mode and loads nothing.

The result: a typical verification loads one circuit, at a moment when the user
is busy reading the login page, instead of several circuits at startup.

**Where these hints came from.** I first built this in our verifier app, the
Reclaim app people install to verify their data, in mid-2025. When the app
opened a verification, it read the provider's configuration, counted how many
requests needed hashing, and loaded the OPRF circuit only if one did, after the
same per-request delay. In a benchmark harness I built at the time, preparing
the circuits a verification needs ahead of time made proving about 12% faster.
The prover and circuits have changed a lot since, so take that as a mid-2025
number; the idea behind it hasn't changed.
Once that had proven itself in the app, I moved the
logic into the SDK in early 2026. Now every app that embeds the SDK gets the same
behaviour, and the verifier app uses the SDK's version instead of its own.

## 3. Download once, cache well, and per isolate

Circuits are downloaded the first time and cached after that. A few details
mattered:

- **Mirrors and retries.** Each file has several mirrors. The downloader tries
  them in order and retries on network errors, timeouts, server errors and empty
  responses. The proving key and the circuit file download in parallel.
- **A platform-native HTTP cache.** On Android we use Cronet with a 200 MB disk
  cache. On iOS we use `URLCache`, with 100 MB of memory and 700 MB of disk. We
  tuned the iOS numbers in both directions: less memory (it had been higher) and
  more disk (the files are large, and a cache miss means another big download).
- **One HTTP client per isolate.** On Android, sharing one native HTTP client
  across Dart isolates throws an illegal-state error. Each isolate that downloads
  creates and keeps its own.

## 4. Keep heavy work off the UI thread, and free native memory every time

Proving, OPRF steps and circuit initialisation all run in long-lived background
isolates (the design is in
[WorkerManager](/blog/7_flutter-background-workers-with-isolates)). The UI
thread never waits on cryptography.

Native memory is the other half. Circuit files and proof inputs are copied into
C memory to hand them to Go. That memory is invisible to Dart's garbage
collector, so a missed `free` is a real leak, and on a phone a few leaked
megabytes per proof adds up. Every native buffer is freed in a `finally` block,
on success and failure alike:

```dart
final keyPointer = toGoSlice(provingKey);
final r1csPointer = toGoSlice(r1cs);
try {
  return bindings.initializeAlgorithm(algorithm.id, keyPointer.ref, r1csPointer.ref) == 1;
} finally {
  calloc.free(keyPointer.ref.data);
  calloc.free(keyPointer);
  calloc.free(r1csPointer.ref.data);
  calloc.free(r1csPointer);
}
```

## 5. The surprise: logging was costing memory and UI time

We expected circuits and WebViews to be the big costs, and they were. What we
didn't expect was how much **logging** cost. Our SDK collects diagnostic logs
and uploads them in batches, so we can debug verifications on phones we'll
never see. Over time we found it was causing both memory growth and ANRs.

**Logs crossing the JavaScript bridge.** The hidden WebViews forward their
`console` output to Dart. Every forwarded call is serialised to JSON and sent
over the bridge. `console.assert` calls turned out to be both frequent and
useless to us, so we stopped forwarding them, which cut memory use during proofs.

**Processing logs on the UI thread.** Each upload batch was truncated,
sanitised and JSON-encoded on the main isolate. Worse, the buffer checked its
size by JSON-encoding everything in it, over and over. On a busy verification
that showed up as ANRs. We fixed it in two steps:

1. Moved batch processing to a background isolate, and replaced the repeated
   "encode everything to measure it" check with a simple count limit. We also
   capped the buffer at 2,000 entries, so logs can't grow without limit when
   uploads fail. In the same release we made sure the WebView's messaging and
   console hooks are installed only once per page, instead of piling up.
2. Then we noticed the background processing used `compute()`, which spawns and
   destroys a brand-new isolate on every call, every five seconds. We replaced
   it with one long-lived log worker for the life of the app.

**Counting entries isn't enough.** A count limit protects against many small
logs, not a few huge ones. A provider that logs a 500 KB payload on every call
would reach gigabytes long before hitting 2,000 entries. So the buffer now also
has a size cap of about 8 million characters, and it evicts the oldest entries
first (a `ListQueue`, so eviction is cheap).

```dart
const _bufferMaxEntries = 2000;
const _bufferMaxChars = 8 * 1024 * 1024;

final ListQueue<_BufferLogEntry> _buffer = ListQueue<_BufferLogEntry>();

void _add(_BufferLogEntry entry) {
  _buffer.addLast(entry);
  _bufferedChars += entry.cost;
  while (_buffer.isNotEmpty && (_buffer.length > _bufferMaxEntries || _bufferedChars > _bufferMaxChars)) {
    _bufferedChars -= _buffer.removeFirst().cost; // O(1) on a ListQueue
  }
}
```

## What I'd take from this

- **In an SDK, you're a guest.** Budget memory and UI time as if the host app
  needs most of it, because it does.
- **Load by need, then by timing.** Lazy loading saves memory. Loading at the
  right moment, after the page the user is looking at, is what makes it
  invisible.
- **One task per expensive resource.** Deduplicate concurrent loads, and let
  failures retry.
- **Free native memory in `finally`.** The garbage collector can't help you
  there.
- **Profile your diagnostics too.** Logging, metrics and tracing run all the
  time, on every phone. Ours cost more than some features.
- **Cap buffers by size, not just count.**

Next, [part 3](/blog/12_running-javascript-in-flutter-without-a-webview): what if
the protocol client didn't need a WebView at all? The series on
[running Go inside Flutter apps](/blog/5_calling-go-from-dart-with-ffi) covers the
native side.
