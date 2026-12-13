---
title: "WorkerManager: long-lived background workers for Flutter, built on isolates"
publish_date: 2026-10-29T09:00:00
summary: "Part 3 of a series on running a Go library inside Flutter apps. Why Isolate.run and compute weren't enough for our Flutter SDK, and how a small WorkerManager gives us long-lived background isolates that keep state, handle many requests at once, forward logs, use platform channels and talk back to the main isolate."
tags: ["flutter", "dart", "isolates", "concurrency", "mobile"]
---

_Part 3 of **Running Go inside Flutter apps** ([why this series](/blog/5_calling-go-from-dart-with-ffi#why-this-series)):_

1. [Calling Go from Dart: cgo, Dart FFI and ffigen](/blog/5_calling-go-from-dart-with-ffi)
2. [Building Go for Android and iOS, and shipping it with Dart build hooks](/blog/6_building-go-for-mobile-with-dart-build-hooks)
3. **WorkerManager: long-lived background workers for Flutter** (this post)
4. [Letting Go call back into Dart](/blog/8_letting-go-call-back-into-dart)
5. [Shipping a Go library inside a Flutter app](/blog/9_go-library-inside-flutter)

---

**In short**

- **Problem:** Go calls take seconds and block the thread they run on, and `compute` starts from scratch every time.
- **Approach:** WorkerManager: long-lived background isolates with a small message protocol.
- **Lesson:** Keep expensive state warm in a worker you control.

In [part 2](/blog/6_building-go-for-mobile-with-dart-build-hooks) the Go
library made it into the app, and Dart can call it. But every call is
synchronous and can take seconds. This post is about the small worker layer I
wrote to run those calls in the background, why I didn't just use `compute`,
and how it works.

## A quick refresher: isolates

Dart doesn't run your code on shared-memory threads. It uses **isolates**: each
isolate has its own memory and its own event loop, and isolates talk only by
sending messages through ports (`SendPort` and `ReceivePort`). A Flutter app's
UI runs on the **main isolate**. If you do two seconds of work there, the app
freezes for two seconds.

Dart gives you two easy ways to move work off the main isolate:

- `Isolate.run(fn)` (and Flutter's older `compute(fn, arg)`): spawn an isolate,
  run one function, return the result, shut the isolate down.
- `Isolate.spawn`: start an isolate and manage the ports yourself.

For one-off work like parsing a big JSON file, `Isolate.run` is perfect.
For our SDK it wasn't enough.

## Why `Isolate.run` didn't fit

Our heavy work happens in a Go library called through Dart FFI. Each call is
synchronous and can take seconds. We needed more than "run this function
somewhere else":

1. **Workers must live a long time.** Spawning an isolate for every call costs
   time, and some state has to stay alive between calls. For example, the
   isolate that registers a Go-to-Dart callback has to stay alive as long as
   Go might call it.
2. **One worker, many requests.** Several proofs can be in flight at once. Each
   caller needs its own result back, in any order.
3. **Errors must come back as errors.** A failure inside the worker should
   throw in the caller, with the stack trace from the worker.
4. **Logs must reach the app.** Logs written inside a background isolate don't
   reach the host app's logger by default.
5. **Workers need platform channels.** On iOS our networking goes through a
   Swift plugin. Calling a plugin from a background isolate needs extra setup.
6. **Workers sometimes need to ask the owner for something.** For example,
   "please load the proving key for algorithm 3", and then wait for it.

So I wrote a small worker layer. It has three parts:

- **`Runnable`**: the job a worker runs.
- **`WorkerManager`**: creates workers for a `Runnable`.
- **`BackgroundWorker`**: a handle to one running isolate.

## The `Runnable`: what a worker does

```dart
abstract class Runnable<INPUT, OUTPUT> {
  const Runnable();

  Future<OUTPUT> call(
    INPUT input, {
    required String debugLabel,
    required ReceivePort receivePort,
    required SendPort sendPort,
  });

  void close() {}
}
```

A `Runnable` gets sent to the new isolate, so it has to be something Dart can
send across. Keeping runnables as small `const` classes with no captured
closures makes that safe. The prover, for example, is just:

```dart
class ProveRunnable extends Runnable<Uint8List, ProofResult> {
  const ProveRunnable();

  @override
  Future<ProofResult> call(Uint8List input, {...}) async {
    final result = ReclaimBindings.instance.prove(...); // synchronous FFI call
    return ...;
  }
}
```

`close()` is where a runnable releases what it holds, such as native callbacks
it registered with Go.

## Using it

From the caller's side, a worker is just an object with an async method:

```dart
final worker = await const WorkerManager(ProveRunnable()).createWorker();

final proof = await worker.executeInBackground(bytes);
final other = await worker.executeInBackground(otherBytes, timeout: const Duration(minutes: 2));

worker.close();
```

In the SDK we create each worker lazily on first use and keep it:

```dart
Future<BackgroundWorker<Uint8List, ProofResult>>? _proveWorker;

Future<ProofResult> groth16Prove(Uint8List bytes) async {
  final worker = await (_proveWorker ??= const WorkerManager(ProveRunnable()).createWorker());
  return worker.executeInBackground(bytes);
}
```

Storing the `Future`, not the worker, matters. If two calls arrive before the
first worker has finished starting, both await the same `Future` and only one
isolate is spawned.

## How it works

Before the details, here's every kind of message that flows between the owner
and a worker:

![The owner sends (id, input) to the worker; the worker sends back (id, result) or a RemoteError, log records, and MessageForOwner requests](/images/blog/worker-messages.svg)

### 1. Spawning and the handshake

When you call `createWorker()`, the owner (the isolate that creates the worker)
opens a port, spawns the isolate, and waits for the worker to send back its own
port. After that, each side has a way to send to the other.

```dart
static Future<BackgroundWorker<I, O>> _spawn<I, O>(Runnable<I, O> runnable, String label) async {
  final initPort = RawReceivePort();
  final connection = Completer<(ReceivePort, SendPort)>.sync();
  initPort.handler = (message) {
    connection.complete((ReceivePort.fromRawReceivePort(initPort), message as SendPort));
  };

  final rootToken = RootIsolateToken.instance;
  if (rootToken == null) throw ArgumentError('Create background workers on root isolate');

  await Isolate.spawn(_startRemoteIsolate, (rootToken, initPort.sendPort, label, runnable));

  final (responses, commands) = await connection.future;
  return BackgroundWorker._(commands, responses, label);
}
```

On the other side, the new isolate sets itself up:

```dart
static void _startRemoteIsolate((RootIsolateToken, SendPort, String, Runnable) args) {
  final (rootToken, sendPort, label, runnable) = args;
  BackgroundIsolateBinaryMessenger.ensureInitialized(rootToken); // platform channels work here now
  final receivePort = ReceivePort(label);
  sendPort.send(receivePort.sendPort);                            // the handshake
  _LogRecordIsolateMessage.setup(sendPort.send);                  // forward logs to the owner
  _handleCommandsToIsolate(receivePort, sendPort, label, runnable);
}
```

Two lines here solve two of the problems from the list:

- **`RootIsolateToken` + `BackgroundIsolateBinaryMessenger`** let a background
  isolate call platform plugins. The token can only be read on the main
  isolate, which is why `createWorker()` refuses to run anywhere else.
- **Log forwarding**: the worker listens to every log record in its own
  isolate and sends it to the owner, which writes it to the real logger. The
  host app sees one stream of logs, labelled with the worker's name.

### 2. Many requests, matched by ID

Each call gets an increasing ID. The owner keeps a `Completer` per ID and sends
`(id, input)` to the worker:

```dart
final Map<int, Completer<Object?>> _activeRequests = {};
int _idCounter = 0;

Future<O> executeInBackground(I input, {Duration? timeout}) async {
  if (_closed) throw StateError('$debugLabel is disposed');
  final completer = Completer<Object?>.sync();
  final id = _idCounter++;
  _activeRequests[id] = completer;
  _commands.send((id, input));
  final future = timeout == null ? completer.future : completer.future.timeout(timeout);
  return await future as O;
}
```

The worker runs the `Runnable` for each message and sends back `(id, result)`.
If the runnable throws, it sends a `RemoteError` instead:

```dart
receivePort.listen((message) async {
  if (message == 'shutdown') { ... }
  final (id, input) = message as (int, I);
  try {
    sendPort.send((id, await runnable.call(input, ...)));
  } catch (e, s) {
    sendPort.send((id, RemoteError(e.toString(), s.toString())));
  }
});
```

Back on the owner, one handler sorts every incoming message:

```dart
void _handleResponsesFromIsolate(dynamic message) {
  if (message is _LogRecordIsolateMessage) return _log(message);              // a log line
  if (message is MessageForOwner) return onMessageFromBackground?.call(message.data); // a request
  final (int id, Object? response) = message as (int, Object?);              // a result
  final completer = _activeRequests.remove(id)!;
  response is RemoteError ? completer.completeError(response) : completer.complete(response);
}
```

Results can arrive in any order and still reach the right caller. Errors
throw in the caller with the worker's stack trace attached.

### 3. When the worker needs the owner

`MessageForOwner` is the third kind of message. It lets a worker ask the owner
to do something. We use it for lazy loading: Go asks the worker for a proving
key, the worker asks the owner (which has access to Flutter assets and the
download cache) to load it, and waits for the answer. The waiting part, and why
Go needed changes to make it possible, is its own story:
[Letting Go call back into Dart](/blog/8_letting-go-call-back-into-dart).

### 4. Shutting down cleanly

`close()` sends a shutdown message. The worker closes its port, calls
`runnable.close()` so the runnable can release native callbacks, and kills its
own isolate:

```dart
if (message == 'shutdown') {
  receivePort.close();
  runnable.close();
  Isolate.current.kill(priority: Isolate.immediate);
  return;
}
```

Any call after `close()` throws a clear `StateError` instead of hanging.

## A pool for the busiest work

Most operations use one long-lived worker. The full TEE protocol run is
different: it's mostly waiting on the network, and a user can start a few
verifications close together. For that we keep a small **pool** of workers
(three by default). A request borrows a worker, runs, and returns it. If all
three are busy, the next request waits its turn instead of spawning a fourth
isolate.

```dart
return _executeRequestPool.compute((worker) async {
  return worker.executeInBackground(input, timeout: const Duration(minutes: 10));
});
```

## What I'd tell someone building this

- **Use `Isolate.run` until you can't.** You need something like this when
  workers have to keep state, take many requests, or talk back.
- **Keep the message types few and explicit.** Here there are three: a result,
  a log line and a request to the owner. One handler sorts them. That keeps the
  protocol easy to follow months later.
- **Make the job a small `const` class.** Sending it to another isolate is
  then always safe, and each job is easy to test on its own.
- **Store the `Future` of a lazily created worker**, so concurrent first calls
  don't spawn duplicates.
- **Forward logs from day one.** Debugging a background isolate without its
  logs is miserable.

The whole layer is about 200 lines of Dart. It runs every heavy operation in our
Flutter SDK: proofs, OPRF, the TEE protocol, lazy circuit loading and iOS
networking.

Next, [part 4](/blog/8_letting-go-call-back-into-dart): what happens when the
Go library, running inside one of these workers, needs to call back into Dart.
