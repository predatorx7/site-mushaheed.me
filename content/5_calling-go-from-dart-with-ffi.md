---
title: "Calling Go from Dart: cgo, Dart FFI and ffigen"
publish_date: 2026-12-13T09:00:00
summary: "Part 1 of a series on running a Go library inside Flutter apps. How a Go function becomes a C function, how Dart calls it with FFI, how ffigen writes the bindings for you, and the rules for memory, errors and panics at the boundary."
tags: ["go", "dart", "flutter", "ffi", "cgo"]
---

_Part 1 of **Running Go inside Flutter apps**:_

1. **Calling Go from Dart: cgo, Dart FFI and ffigen** (this post)
2. [Building Go for Android and iOS, and shipping it with Dart build hooks](/blog/6_building-go-for-mobile-with-dart-build-hooks)
3. [WorkerManager: long-lived background workers for Flutter](/blog/7_flutter-background-workers-with-isolates)
4. [Letting Go call back into Dart](/blog/8_letting-go-call-back-into-dart)
5. [Shipping a Go library inside a Flutter app](/blog/9_go-library-inside-flutter)

---

At Reclaim Protocol, our SDK proves facts about a user's web accounts without
revealing the rest of their data. The cryptography behind it (zero-knowledge
proofs and a TEE + MPC protocol) is written in Go. Our Flutter SDK runs that Go
code directly on the phone.

This first post covers the foundation: how Dart code calls a Go function at
all.

## Why not platform channels?

The usual way for Flutter to reach native code is a **platform channel**: Dart
sends a message to Swift or Kotlin, which runs some code and sends a message
back. That's fine for "open the camera", but not for us:

- Our Go code isn't Swift or Kotlin. We'd need glue in both languages, on top of
  a way to call Go from each.
- Every call serializes its arguments into a message. Our inputs and outputs can
  be large byte arrays.

**Dart FFI** (`dart:ffi`) skips all of that. Dart calls a C function directly,
in the same process, with no messages. So the plan is:

![Dart calls C functions through Dart FFI; Go provides those C functions through cgo](/images/blog/ffi-overview.svg)

Go can pretend to be a C library, and Dart can call C libraries. That's the
whole trick.

## Step 1: make Go look like C

**cgo** is the part of the Go toolchain that connects Go and C. Two things
turn a Go function into a C function:

1. `import "C"` in the file.
2. An `//export` comment above the function.

```go
package main

import "C"
import "unsafe"

//export reclaim_get_version
func reclaim_get_version() *C.char {
	return C.CString("1.0.0") // allocated with C's malloc, not by Go
}

//export Free
func Free(pointer unsafe.Pointer) {
	C.free(pointer)
}

func main() {} // required for a library build, never called
```

Build it as a shared library and cgo also writes a C header for you:

```bash
go build -buildmode=c-shared -o libreclaim.so ./lib
# produces libreclaim.so and libreclaim.h
```

The header contains a C declaration for every exported function. A Go function
with two return values becomes a C function returning a small struct:

```go
//export Prove
func Prove(params []byte) (proofRes unsafe.Pointer, resLen int) { ... }
```

```c
struct Prove_return {
	void* r0; /* proofRes */
	GoInt r1; /* resLen */
};
extern struct Prove_return Prove(GoSlice params);
```

And a Go `[]byte` parameter becomes a `GoSlice`, a struct with a data pointer, a
length and a capacity.

## Step 2: let ffigen write the Dart side

You could write the Dart declaration for every C function by hand. With more
than a handful of functions, that's slow and easy to get wrong: one mismatched
integer size and you get memory corruption instead of an error.

**[ffigen](https://pub.dev/packages/ffigen)** reads the C header and writes the
Dart bindings for you. Our whole config is a small Dart script:

```dart
import 'package:ffigen/ffigen.dart';

Future<void> main() async {
  final root = Platform.script.resolve('../');
  await FfiGenerator(
    output: Output(dart: DartOutput(path: root.resolve('lib/src/common/libreclaim/libreclaim.g.dart'))),
    input: Input(entryPoints: [root.resolve('src/libreclaim.h')]),
    visitors: [Visitor(func: (node) => node.isIncluded = true)],
  ).generate();
}
```

The output looks like this:

```dart
@ffi.Native<Prove_return Function(GoSlice)>()
external Prove_return Prove(GoSlice params);

@ffi.Native<ffi.Pointer<ffi.Char> Function()>()
external ffi.Pointer<ffi.Char> reclaim_get_version();
```

The `@Native` annotation is the modern way to bind a C function. There's no
`DynamicLibrary.open('libreclaim.so')` call and no path to get right on each
platform. Dart finds the library through **native assets**, which part 2
covers.

Whenever the Go API changes, we regenerate. Nobody edits the generated file.
A small hand-written wrapper class sits on top and is the only thing the rest
of the plugin uses:

```dart
final class ReclaimBindings {
  const ReclaimBindings._();
  static const instance = ReclaimBindings._();

  libreclaim.Prove_return prove(libreclaim.GoSlice params) => libreclaim.Prove(params);
  void free(Pointer<Void> pointer) => libreclaim.Free(pointer);
  // ...
}
```

## Step 3: call it, and decide who owns the memory

Dart's garbage collector doesn't know about C memory, and Go's garbage collector
doesn't know about Dart's. Anything that crosses the boundary needs exactly one
owner, decided up front.

**Dart to Go.** Dart allocates the input in C memory with `calloc`, wraps it in
a `GoSlice`, calls Go, and frees it as soon as the call returns:

```dart
Pointer<GoSlice> toGoSlice(Uint8List bytes) {
  final slice = calloc<GoSlice>();
  final data = calloc<Uint8>(bytes.length);
  data.asTypedList(bytes.length).setAll(0, bytes);
  slice.ref
    ..data = data.cast()
    ..len = bytes.length
    ..cap = bytes.length;
  return slice;
}

final input = toGoSlice(bytes);
final result = ReclaimBindings.instance.prove(input.ref);
calloc.free(input.ref.data);
calloc.free(input);
```

Go must not keep that pointer after it returns. If it needs the data later, it
copies it into Go memory first.

**Go to Dart.** Go returns results in C memory (`C.CString`, `C.CBytes`), never
as a pointer into Go memory, because Go's garbage collector could free or move
its own memory. Dart copies the bytes into a Dart object, then hands the pointer
back to Go to free:

```dart
final proof = String.fromCharCodes(result.r0.cast<Uint8>().asTypedList(result.r1));
ReclaimBindings.instance.free(result.r0); // Go allocated it, so Go frees it
```

Why not free it with Dart's `calloc.free`? Both usually end up calling C's
`free`, but there's no guarantee they use the same allocator. Freeing memory
with the library that allocated it is always safe.

## Step 4: errors and panics

A C function can't throw. So errors come back as values:

- Simple functions return an **error code** (an enum in the header), and a
  helper turns the code into a message.
- Functions that return data return **JSON**. A failure is a JSON error object
  instead of a result, which the Dart side checks before using it.

There's one thing you must handle in every exported Go function: **panics**. An
uncaught Go panic in a library takes down the whole app, not just the call.
So each export recovers and turns the panic into an error result:

```go
//export Prove
func Prove(params []byte) (proofRes unsafe.Pointer, resLen int) {
	defer func() {
		if err := recover(); err != nil {
			b, _ := marshalRecoveredPanic(err) // {"error": "..."} as JSON
			proofRes, resLen = C.CBytes(b), len(b)
		}
	}()
	// ... real work
}
```

On the Dart side, a result that isn't valid output becomes a normal Dart
exception that the caller can catch and report.

## What we have so far

At this point Dart can call Go, pass bytes both ways, free memory correctly and
get errors instead of crashes. Three problems remain, and they're the rest of
the series:

- The library must be **built for every phone CPU** and get into the app.
  That's [part 2](/blog/6_building-go-for-mobile-with-dart-build-hooks).
- FFI calls are synchronous, and ours take seconds, so they must run **off the
  UI thread**. That's
  [part 3](/blog/7_flutter-background-workers-with-isolates).
- Sometimes **Go needs to call Dart**. That's
  [part 4](/blog/8_letting-go-call-back-into-dart).
