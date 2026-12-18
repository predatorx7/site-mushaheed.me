---
title: "Building Go for Android and iOS, and shipping it with Dart build hooks"
publish_date: 2026-10-22T09:00:00
summary: "Part 2 of a series on running a Go library inside Flutter apps. Cross-compiling Go with cgo for every phone CPU, the iOS limitation that Go can't build a shared library, keeping the binary small, and using Dart native assets so the right library lands in every app build."
tags: ["go", "flutter", "dart", "ios", "android", "build"]
---

_Part 2 of **Running Go inside Flutter apps** ([why this series](/blog/5_calling-go-from-dart-with-ffi#why-this-series)):_

1. [Calling Go from Dart: cgo, Dart FFI and ffigen](/blog/5_calling-go-from-dart-with-ffi)
2. **Building Go for Android and iOS, and shipping it with Dart build hooks** (this post)
3. [WorkerManager: long-lived background workers for Flutter](/blog/7_flutter-background-workers-with-isolates)
4. [Letting Go call back into Dart](/blog/8_letting-go-call-back-into-dart)
5. [Shipping a Go library inside a Flutter app](/blog/9_go-library-inside-flutter)

---

**In short**

- **Problem:** One Go library has to become two Android and three iOS binaries, and reach every app that uses the plugin.
- **Approach:** Cross-compile with the Android NDK and Xcode, then ship the binaries with Dart build hooks instead of Gradle and CocoaPods.
- **Lesson:** Let the build hook own the binary end to end.

[Part 1](/blog/5_calling-go-from-dart-with-ffi) showed how Dart calls a Go
function once Go has been built as a C library. On a laptop, that's one
`go build` command. On phones it's more work:

- Each phone CPU needs its own binary, plus separate builds for simulators.
- Android and iOS have different rules for native libraries.
- App size matters, and Go binaries are not small by default.
- The right binary has to end up in each app build, without the app developer
  doing anything.

Here's the whole pipeline this post walks through:

![Go source builds into two Android .so files and three iOS dylibs; hook/build.dart picks one binary for each app build](/images/blog/go-mobile-build.svg)

## Building for Android

Go supports `-buildmode=c-shared` for Android, so this part is straightforward.
cgo needs a C compiler for the target, and the Android NDK ships one clang per
ABI and minimum API level:

```bash
CGO_ENABLED=1 GOOS=android GOARCH=arm64 \
CC=$NDK_BIN/aarch64-linux-android21-clang \
CXX=$NDK_BIN/aarch64-linux-android21-clang++ \
go build -tags=mobile -trimpath -ldflags '-s -w' \
  -buildmode=c-shared -o assets/android/arm64-v8a/libreclaim.so ./lib
```

We ship two ABIs: `arm64-v8a` for real phones and `x86_64` for emulators. Nearly
every phone in use today is 64-bit, so we don't build the 32-bit ones.

## Building for iOS: Go can't do `c-shared` here

On iOS, Go only supports `-buildmode=c-archive`, which produces a static
library (`.a`), not a dynamic one. Our way around it: build the archive, then
turn it into a dynamic library ourselves with Apple's own linker.

```bash
SDK_PATH=$(xcrun --sdk iphoneos --show-sdk-path)
CLANG=$(xcrun --sdk iphoneos --find clang)
TARGET=arm64-apple-ios15.0

CGO_ENABLED=1 GOOS=ios GOARCH=arm64 \
CC="$CLANG -target $TARGET -isysroot $SDK_PATH" \
go build -tags=mobile -trimpath -ldflags="-s -w" \
  -buildmode=c-archive -o build/libreclaim.a ./lib

"$CLANG" -dynamiclib -target "$TARGET" -isysroot "$SDK_PATH" \
  -force_load build/libreclaim.a \
  -install_name "@rpath/libreclaim.dylib" \
  -lresolv -framework CoreFoundation -framework Security \
  -o build/libreclaim.dylib

strip -x -S build/libreclaim.dylib
```

A few flags carry most of the weight:

- **`-force_load`** pulls every object file from the archive into the dylib.
  Without it the linker drops anything nothing in this link step calls, and
  nothing does: Dart looks the functions up by name at runtime.
- **`-install_name @rpath/...`** lets the app find the library inside its own
  bundle.
- **`-lresolv`, `CoreFoundation`, `Security`** are the system libraries Go's
  runtime and networking need on iOS.
- **The minimum iOS version in `TARGET`** must be set explicitly. If you leave it
  out, clang uses the SDK's version, and the library refuses to load on older
  iOS versions your app still supports.
- **Consider `-headerpad_max_install_names`.** When Flutter bundles the dylib
  (more on that below), it wraps it in a framework and uses `install_name_tool`
  to change its install name to a longer `@rpath/<name>.framework/<name>`. The
  new name has to fit in the spare space in the library's header. Our device
  library has plenty, but our arm64 simulator library has only 64 bytes spare,
  and the rename uses 16 of them. It works today with little margin. This flag
  reserves room for any name, so the rename can't fail later.

We build this three times: device `arm64`, simulator `arm64` (Apple silicon
Macs) and simulator `x86_64` (Intel Macs). Note that "arm64 device" and "arm64
simulator" are different targets and need different binaries.

## Keeping the binary small

A Go library carries its own runtime, so every byte you can drop helps app size:

- **`-ldflags '-s -w'`** removes the symbol table and debug information.
- **`-trimpath`** removes your machine's file paths from the binary. Smaller,
  and nothing about your laptop leaks into a shipped app.
- **A `mobile` build tag.** The same Go code also runs on servers. Code that
  only servers need sits behind build tags, so it never compiles into the phone
  library. Cutting dependencies this way was one of the bigger size wins.
- **`strip -x -S`** on the iOS dylib, after linking.

## Before build hooks: how we used to ship it

Building the binaries is half the job. The other half is getting the right one
into every app that uses the plugin. The plugin's first packaging followed the
setup I had built earlier for our
[gnark ZK operator plugin](https://github.com/reclaimprotocol/reclaim-gnark-zkoperator-flutter):
the classic Flutter way, with each platform's own build system.

**Android: Gradle and `jniLibs`.** The built `.so` files were committed to the
plugin's `android/src/main/jniLibs/<abi>/` folders. Gradle packages anything in
`jniLibs` into the app automatically, and Android makes the right ABI's library
available to the app. Dart then opened the library by name at runtime.

**iOS: CocoaPods and an XCFramework.** The static Go archives were combined into
one `libreclaim.xcframework` (a device slice, plus one simulator slice for arm64
and x86_64). The plugin's podspec listed it under `vendored_frameworks`, so
CocoaPods linked it into the plugin's own framework. Dart opened that framework.

![Before build hooks: Android .so files went through Gradle's jniLibs, the iOS static XCFramework went through a CocoaPods podspec, and a Dart loader opened each with DynamicLibrary.open](/images/blog/go-mobile-build-before.svg)

**Dart: open the library yourself.** The Dart side had to know where each build
system put the library:

```dart
final DynamicLibrary _dylib = () {
  if (Platform.isIOS) {
    const packageName = 'reclaim_tee_operator_flutter';
    return DynamicLibrary.open('$packageName.framework/$packageName');
  }
  if (Platform.isAndroid) {
    return DynamicLibrary.open('libreclaim.so');
  }
  throw UnsupportedError('Platform ${Platform.operatingSystem} is not supported');
}();

final ReclaimBindings _bindings = ReclaimBindings(_dylib);
```

The ffigen bindings of that time were a class, `ReclaimBindings`, built from that
`DynamicLibrary`: every function looked up its symbol by name the first time it
was called.

It worked, but it spread one job across three places:

- **Two native build systems**, each with its own config, its own folder layout
  and its own ways to fail.
- **Hard-coded paths in Dart** that silently depended on how CocoaPods named and
  linked the plugin's framework, and on Gradle's `jniLibs` conventions.
- **Every change touched several layers.** A new architecture or a new iOS
  packaging option (such as Swift Package Manager, which Flutter now supports
  alongside CocoaPods) meant editing Gradle, the podspec, the XCFramework build
  and the Dart loader together.

## Moving to build hooks

In December 2025 I moved the plugin to **Dart native assets**. The package now
includes a `hook/build.dart` file, and Flutter runs it during every app build.
The hook is told which OS and CPU the build is for, and it answers with the
binary to bundle. One Dart file replaces the Gradle and CocoaPods packaging, and
the Dart loader disappears completely.

It took three steps to get right, which I think is the most useful part to
share:

| When | Android | iOS |
|---|---|---|
| Before Dec 2025 | `.so` in `jniLibs`, `DynamicLibrary.open` | Static XCFramework via CocoaPods, `DynamicLibrary.open` on the plugin framework |
| Dec 2025, first try | `LookupInProcess`, still relying on `jniLibs`: didn't load, fixed the next day | `LookupInExecutable`: Go linked statically into the app |
| Dec 2025, the fix | `DynamicLoadingBundled` with the `.so` from the package's `assets/` | (unchanged) |
| Aug 2026 | (unchanged) | `DynamicLoadingBundled` with our own `.dylib` |

The first try kept one foot in the old world: it told Dart "the symbols will
already be in the process", while the old build systems still did the actual
packaging. On Android that broke straight away, because nothing guaranteed the
library was loaded before Dart looked for it. Handing the file itself to the
hook (`DynamicLoadingBundled`) fixed it.

iOS seemed fine with `LookupInExecutable` for months, until App Store builds
started stripping the Go functions out of the app. That story, and why
`DynamicLoadingBundled` ended it, is in the
[last part](/blog/9_go-library-inside-flutter). The lesson from both platforms
is the same: let the hook own the binary end to end.

Here's the hook today:

```dart
void main(List<String> args) async {
  await build(args, (input, output) async {
    if (!input.config.buildCodeAssets) return;
    final code = input.config.code;

    final Uri? file = switch (code.targetOS) {
      OS.android => switch (code.targetArchitecture) {
          Architecture.arm64 => input.packageRoot.resolve('assets/android/arm64-v8a/libreclaim.so'),
          Architecture.x64 => input.packageRoot.resolve('assets/android/x86_64/libreclaim.so'),
          _ => null,
        },
      OS.iOS => switch (code.targetArchitecture) {
          Architecture.arm64 when code.iOS.targetSdk == IOSSdk.iPhoneSimulator =>
            input.packageRoot.resolve('assets/ios/ios-arm64-simulator/libreclaim.dylib'),
          Architecture.arm64 => input.packageRoot.resolve('assets/ios/ios-arm64/libreclaim.dylib'),
          Architecture.x64 => input.packageRoot.resolve('assets/ios/ios-x86_64-simulator/libreclaim.dylib'),
          _ => null,
        },
      _ => null,
    };

    if (file == null) {
      Logger.root.warning('Building without native library: unsupported target');
      return;
    }

    output.assets.code.add(CodeAsset(
      package: input.packageName,
      name: 'src/common/libreclaim/libreclaim.g.dart',
      linkMode: DynamicLoadingBundled(),
      file: file,
    ));
  });
}
```

(Our real hook is split into a few helper functions, but this is all it does.)

Three parts matter:

- **`name`** is the asset ID. It matches the Dart file with the generated
  `@Native` bindings from [part 1](/blog/5_calling-go-from-dart-with-ffi).
  That's how Dart knows which library to search when you call `Prove(...)`.
  There's no `DynamicLibrary.open` and no path handling in your Dart code.
- **`DynamicLoadingBundled()`** says "copy this library into the app and load it
  at runtime". On iOS, Flutter's tooling also wraps it in a framework, signs it
  and embeds it. As the table above shows, this is the mode that finally
  worked on both platforms.
- **Unsupported targets log a warning and return** instead of failing. An app
  that adds the plugin can still build for, say, desktop. It just won't have
  the native features there.

## Regenerating the bindings

When the Go API changes, two things must happen: rebuild the binaries and
regenerate the Dart bindings. The header only depends on the exported
functions, not the target CPU, so we create it with a quick host build and run
ffigen on it:

```make
gen_bindings:
	go build -C $(GO_RECLAIM_DIR) -trimpath -buildmode=c-archive -o $(BUILD_DIR)/../libreclaim.o $(GO_TARGET_FILES)
	rm -rf $(BUILD_DIR)/../libreclaim.o
	cd $(PROJECT_DIR) && dart run tool/ffigen.dart
```

`make android`, `make ios` and `make gen_bindings` cover everything. The built
binaries live in the package's `assets/` folder, where the build hook picks them
up.

## Checklist

- Android: `c-shared`, NDK clang per ABI, ship `arm64-v8a` and `x86_64`.
- iOS: `c-archive`, then `clang -dynamiclib -force_load`. Build device, arm64
  simulator and x86_64 simulator. Set the minimum iOS version explicitly, and
  consider `-headerpad_max_install_names`.
- Always: `-trimpath -ldflags '-s -w'`, a `mobile` build tag, `strip` on iOS.
- Ship through `hook/build.dart` with `DynamicLoadingBundled`, and warn instead
  of failing on unsupported targets.
- Regenerate bindings with ffigen whenever the exported API changes.

Next: the library is in the app and Dart can call it, but each call blocks for
seconds. [Part 3](/blog/7_flutter-background-workers-with-isolates) is about
running those calls without freezing the UI.

## Thanks

Thanks to [Simon Binder](https://github.com/simolus3), author of drift and the
sqlite3 Dart package, for reading this post and asking about
`-headerpad_max_install_names`.
