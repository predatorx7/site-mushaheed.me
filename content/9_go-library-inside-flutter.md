---
title: "Shipping a Go library inside a Flutter app: putting it together, and a crash that only happened on TestFlight"
publish_date: 2026-11-12T09:00:00
summary: "Part 5 of a series on running a Go library inside Flutter apps. How the pieces fit together in Reclaim's Flutter SDK, how proving keys load lazily without blocking the UI, and the three fixes it took to stop iOS App Store builds from crashing."
tags: ["flutter", "dart", "go", "ffi", "ios", "android", "mobile"]
---

_Part 5 of **Running Go inside Flutter apps** ([why this series](/blog/5_calling-go-from-dart-with-ffi#why-this-series)):_

1. [Calling Go from Dart: cgo, Dart FFI and ffigen](/blog/5_calling-go-from-dart-with-ffi)
2. [Building Go for Android and iOS, and shipping it with Dart build hooks](/blog/6_building-go-for-mobile-with-dart-build-hooks)
3. [WorkerManager: long-lived background workers for Flutter](/blog/7_flutter-background-workers-with-isolates)
4. [Letting Go call back into Dart](/blog/8_letting-go-call-back-into-dart)
5. **Shipping a Go library inside a Flutter app** (this post)

---

**In short**

- **Problem:** All the pieces from parts 1 to 4, working together in a production app.
- **Approach:** Proving keys load only when needed, and an iOS crash that only appeared in App Store builds is fixed by shipping our own dynamic library.
- **Lesson:** Test the build your users get, not only the one you debug.

At Reclaim Protocol, our SDK lets an app prove something about a user's
account on a website (for example, "this person is a verified seller") without
the app ever seeing the password or the full page. The heavy part of that is
cryptography: zero-knowledge proofs and a TEE + MPC protocol. That code is
written in Go.

Our users build apps in Flutter, native iOS, native Android and React Native.
Rewriting the cryptography in Dart, Swift and Kotlin was never an option. So I
lead a Flutter plugin that runs the Go library directly inside the app, on the
phone.

The first four parts of this series each cover one building block. This last
part shows how they fit together, how proving keys load only when needed, and
the iOS crash that only showed up after an App Store build.

## Terms used in this post

If you haven't worked across Dart and native code before, these are the
pieces involved:

- **Dart FFI** (`dart:ffi`): Dart's way of calling C functions directly, with
  no platform channel and no Swift or Kotlin in between. You describe the C
  function's signature in Dart and call it like a normal function.
- **cgo**: the part of the Go toolchain that lets Go code call C and be called
  from C. With it, a Go package can be built as a C library plus a C header.
- **[ffigen](https://pub.dev/packages/ffigen)**: a Dart tool that reads a C
  header and writes the Dart FFI bindings for you, so you don't type every
  signature by hand.
- **Isolate**: Dart's unit of concurrency. Each isolate has its own memory and
  event loop, and isolates talk only by passing messages. Flutter's UI runs on
  the main isolate.
- **Dart native assets** (build hooks): a newer Dart and Flutter feature where
  a package's `hook/build.dart` tells the build which native libraries to
  bundle, for each platform and CPU.
- **`NativeCallable`**: turns a Dart function into a C function pointer, so
  native code (here, Go) can call Dart.

## The shape of it

<img src="/images/blog/go-flutter-shape.svg" alt="Flutter UI calls background isolates asynchronously; they call the Go library through Dart FFI; the library ships as .so on Android and .dylib on iOS" width="440" />

Four building blocks make this work. Each has its own post:

1. **Calling Go from Dart.** cgo builds Go as a C library with a C header.
   ffigen turns the header into Dart bindings. Every pointer that crosses the
   boundary has one owner, and every exported Go function recovers from panics.
   ([Part 1](/blog/5_calling-go-from-dart-with-ffi))
2. **Building and shipping it.** Go is cross-compiled for each phone CPU. On iOS
   Go can only build a static library, so we wrap it into a dylib ourselves. A
   `hook/build.dart` hands Flutter the right binary for every build.
   ([Part 2](/blog/6_building-go-for-mobile-with-dart-build-hooks))
3. **Keeping the UI smooth.** FFI calls are synchronous and ours take seconds,
   so every heavy call runs in a long-lived background isolate managed by a small
   `WorkerManager`. ([Part 3](/blog/7_flutter-background-workers-with-isolates))
4. **Go calling Dart.** Go needs the app for logs, proving keys and iOS
   networking. Dart's `NativeCallable.listener` can't return a value, so I
   changed the Go library's callbacks to carry a request ID, with Dart reporting
   results back through completion functions.
   ([Part 4](/blog/8_letting-go-call-back-into-dart))

## Loading proving keys only when needed

Proving keys are large, and each proof algorithm has its own. Loading all of
them at startup costs memory and time the user may never need. So the Go
library asks for an algorithm's key only when a proof first needs it.

Here's the path a request takes:

1. A proof starts in a background worker and Go finds its algorithm isn't loaded.
2. Go calls the app's callback with the algorithm ID and waits on a channel
   ([part 4](/blog/8_letting-go-call-back-into-dart)).
3. The callback runs in a background worker. But only the main isolate can read
   Flutter assets and the download cache, so the worker asks the main isolate
   to load the key, using the worker's "message for owner" channel
   ([part 3](/blog/7_flutter-background-workers-with-isolates)).
4. The worker waits until the main isolate is done, then tells Go the result
   with `MarkZKInitComplete`. Go's proof continues.

The waiting in step 4 is done with a tiny struct in shared memory. The worker
allocates it, sends its address to the main isolate, and checks a flag:

```dart
final signal = calloc<SyncSignal>(); // isDone = 0, result = 0
sendPort.send(MessageForOwner((algorithmId: id, signalAddress: signal.address)));

while (signal.ref.isDone == 0) {
  sleep(const Duration(milliseconds: 1)); // runs on a worker thread, never the UI
}
bindings.markZKInitComplete(id, signal.ref.result == 1);
calloc.free(signal);
```

We send the address as an `int`, because raw pointers can't go through a
`SendPort`. The main isolate loads the keys, sets `result`, then flips
`isDone`. It looks primitive, but it's simple to reason about and it only ever
blocks a background thread.

## The crash that only happened on TestFlight

This was the most instructive bug I've worked on in this plugin.

Everything worked in debug builds, in `flutter run --release`, and on the
simulator. Then a build from TestFlight crashed on real phones the moment the
SDK started: Dart couldn't find the Go functions.

It took three rounds to fix properly.

**Round 1: dead-code stripping.** At the time, the Go code was linked
statically into the app, and Dart looked its functions up by name in the app
executable. In release mode Apple's linker removes any function it can't prove
is used. No Swift or C code called the Go functions (only Dart, by name, at
runtime), so the linker removed them. The fix was a small C file that takes
the address of every exported function and marks the array `used`, which
forces the linker to keep them. That fixed `flutter run --release`.

**Round 2: the archive strip step.** TestFlight still crashed. An App Store
archive runs one more step, `strip`, and Xcode's default for app targets
removes even global symbols. We set `STRIP_STYLE = non-global` on the host app
through the podspec. It worked, but it depended on the host app's build
settings, which a plugin shouldn't control. It also left a new trap: every new
Go function had to be added to that C file by hand, or it would work in debug
and crash in release.

**Round 3: the real fix.** We stopped linking Go into the app executable at
all. The build hook now ships `libreclaim.dylib` as its own dynamic library,
and Flutter's native-assets tooling wraps it in a framework, signs it, and
embeds it. A dynamic library's exported functions survive stripping by design,
so it no longer matters what the host app's Xcode settings are. The C file
went away, and so did the rule about adding every new Go function to it.

A bonus problem disappeared too. With the old setup, Xcode could build a second
copy of the library into the app, and then the app had two separate Go
runtimes: the log callback was set in one copy and the protocol ran in the
other. With one bundled dylib, there is exactly one.

What I took from it:

- **Test the exact artifact users get.** "Release mode" on your machine is not
  an App Store archive. Our release checklist now includes a TestFlight build on
  a real device.
- **Prefer the platform's packaging over tricks.** Each linker workaround fixed
  one symptom and added a rule people had to remember. Using Dart native assets
  the way they're meant to be used removed the whole class of bugs.
- **Write the "why" next to the fix.** Every one of those workarounds had a long
  comment explaining which build step it fought. That made the third, simpler
  fix much easier to find.

## Checklist for the whole series

- Build Go with `-trimpath -ldflags '-s -w'` and a mobile build tag.
- Android: `c-shared` per ABI with the NDK's clang.
- iOS: `c-archive`, then wrap it into a dylib with `clang -dynamiclib -force_load`.
  Set the minimum iOS version explicitly.
- Generate bindings with `ffigen`; never hand-edit them.
- Ship binaries through a `hook/build.dart` with `DynamicLoadingBundled`.
- Recover from panics in every exported Go function.
- One owner per pointer: Dart frees what Dart allocates, Go frees what Go allocates.
- Run every Go call in a reusable background isolate.
- Use `NativeCallable.listener` for callbacks from Go, and design those callbacks
  to return nothing.
- Load large assets, like proving keys, only when they're first needed.
- Test a real TestFlight build on a real device before every release.

If you're working on something similar, or want to compare notes on Flutter,
Go or mobile SDKs, I'd be happy to hear from you on
[LinkedIn](https://www.linkedin.com/in/syedmushaheed).
