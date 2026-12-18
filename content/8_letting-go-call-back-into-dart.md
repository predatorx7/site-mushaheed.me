---
title: "Letting Go call back into Dart: NativeCallable, request IDs and a C API that never blocks"
publish_date: 2026-11-05T09:00:00
summary: "Part 4 of a series on running a Go library inside Flutter apps. Dart's NativeCallable.listener lets any thread call into Dart, but only with no return value. Here's how I changed our Go library's C API so Go can still ask Dart for answers (proving keys, network reads, connections) using request IDs, channels and completion functions."
tags: ["go", "dart", "flutter", "ffi", "cgo", "concurrency"]
---

_Part 4 of **Running Go inside Flutter apps** ([why this series](/blog/5_calling-go-from-dart-with-ffi#why-this-series)):_

1. [Calling Go from Dart: cgo, Dart FFI and ffigen](/blog/5_calling-go-from-dart-with-ffi)
2. [Building Go for Android and iOS, and shipping it with Dart build hooks](/blog/6_building-go-for-mobile-with-dart-build-hooks)
3. [WorkerManager: long-lived background workers for Flutter](/blog/7_flutter-background-workers-with-isolates)
4. **Letting Go call back into Dart** (this post)
5. [Shipping a Go library inside a Flutter app](/blog/9_go-library-inside-flutter)

---

**In short**

- **Problem:** Go needs answers from Dart, but the only Dart callback any thread can call can't return a value.
- **Approach:** Request IDs and completion functions: Go asks, Dart answers later, and Go waits on a channel with a timeout.
- **Lesson:** Turn one two-way call into two one-way calls.

**Why connect Go and Dart at all?** At Reclaim Protocol, a user taps "Verify"
in a Flutter app, and the phone has to produce a zero-knowledge proof about
their web account. That cryptography is written in Go, and the same Go code
runs in our native iOS, Android and React Native SDKs too. Rewriting it in Dart
would mean keeping a second copy of security-critical code correct forever. So
the Flutter app calls the Go library directly, and the two languages have to
talk inside one process. The same applies to any app that wants to reuse a Go,
C or Rust library instead of rewriting it.

So far in this series, calls go one way: Dart calls Go. But our Go library
sometimes needs to call Dart: for logs, for lazy loading of proving keys and for
networking on iOS. Getting that to work meant changing the Go library itself, in
[reclaim-tee#8](https://github.com/reclaimprotocol/reclaim-tee/pull/8) and
[reclaim-tee#12](https://github.com/reclaimprotocol/reclaim-tee/pull/12).
This post explains why, and the pattern I used.

## Why Go needs to call Dart at all

Most calls go from Dart into Go: "prove this", "run this protocol". But the Go
library sometimes needs something only the app has:

- **Proving keys.** They're large, so we don't load all of them at startup. When
  a proof needs an algorithm that isn't loaded yet, Go asks the app for it. The
  app reads it from its assets or download cache.
- **Network connections on iOS.** We want connections to go through Apple's
  own networking stack (`NWConnection`), which respects VPN tunnels like the
  rest of the app. So Go hands connect, read and write to the app.
- **Logs and progress**, so the app can show a progress bar and keep one stream
  of logs.

In C terms, the app gives Go a few **function pointers**, and Go calls them.

## The catch: Dart's two kinds of native callbacks

Dart turns a Dart function into a C function pointer with `NativeCallable`. It
comes in two kinds:

| | `NativeCallable.isolateLocal` | `NativeCallable.listener` |
|---|---|---|
| Who can call it | Only the thread that is running that isolate | Any thread |
| Return value | Yes | No, must return `void` |
| When the Dart code runs | Immediately, during the call | Later, on the isolate's event loop |

Go runs its code on threads that Go manages. When Go calls a function pointer,
the call comes from one of those threads, not from the Dart isolate's thread.
Calling an `isolateLocal` callback from such a thread crashes the app. So the
only safe choice is **`listener`**, and a listener can't return anything.

That was a problem, because our C API expected answers:

```c
// Before: every callback returns its result directly
typedef bool (*zk_init_callback_t)(unsigned char algorithm_id);

typedef connection_result_t (*native_connect_cb_t)(int conn_type, const char* url, int timeout_ms);
typedef read_result_t       (*native_read_cb_t)(native_conn_handle_t handle, int max_bytes, int timeout_ms);
typedef int                 (*native_write_cb_t)(native_conn_handle_t handle, const unsigned char* data, int length);
```

There's a second reason this design couldn't work on iOS anyway: `NWConnection`
is asynchronous. A callback that must return the bytes it read, right now, is a
poor fit for an API that tells you "here are your bytes" later.

## The pattern: request IDs and completion functions

The fix is to split each "call and return" into two one-way calls:

1. **Go to Dart:** "please do X, and here is a request ID". Returns `void`.
2. **Dart to Go:** "here is the result for request ID N". This is a normal
   exported Go function that Dart calls through FFI whenever the work is done.

In between, Go waits on a channel for that ID, with a timeout. Here's one read,
end to end:

![Go calls a void Dart callback with a request ID; Dart reads through Swift's NWConnection, submits the result with the same ID, and that wakes the waiting Go Read](/images/blog/go-dart-request-id.svg)

```c
// After: callbacks return nothing and carry a request ID
typedef void (*native_connect_cb_t)(int64_t req_id, int conn_type, const char* url, int timeout_ms);
typedef void (*native_read_cb_t)(int64_t req_id, native_conn_handle_t handle, int max_bytes, int timeout_ms);
typedef void (*native_write_cb_t)(int64_t req_id, native_conn_handle_t handle, const unsigned char* data, int length);
```

### The Go side

If you come from Dart, two Go features do the waiting here:

- A **channel** (`chan`) is a pipe between goroutines (Go's lightweight
  threads). One side sends a value with `ch <- value`, the other receives it with
  `<-ch`, and the receiver blocks until a value arrives. Used once, a channel
  works much like a Dart `Completer`: the sender completes it, the receiver
  awaits it.
- **`select`** waits on several channels at once and continues with whichever
  is ready first. With `time.After`, a channel that receives a value after a
  delay, it becomes "wait for the result, or give up after 35 seconds".

A **buffered** channel (`make(chan T, 1)`) can hold one value even when nobody
is receiving yet, so the sender doesn't have to wait.

A small registry maps request IDs to channels:

```go
var (
	reqIDCounter int64
	reqMutex     sync.RWMutex
	pendingReqs  = make(map[int64]chan interface{})
)

func generateReqID() int64 { return atomic.AddInt64(&reqIDCounter, 1) }

func completeReq(reqID int64, result interface{}) {
	reqMutex.RLock()
	ch, ok := pendingReqs[reqID]
	reqMutex.RUnlock()
	if ok {
		select {
		case ch <- result: // deliver the result
		default: // already delivered, or nobody is waiting: never block the caller
		}
	}
}
```

A read on a delegated connection now looks like this. To the rest of the Go
code it is still an ordinary blocking `net.Conn.Read`:

```go
func (c *DelegatedConn) Read(b []byte) (int, error) {
	reqID := generateReqID()
	ch := make(chan interface{}, 1)
	registerReq(reqID, ch)
	defer unregisterReq(reqID)

	C.call_native_read_async(C.int64_t(reqID), c.handle, C.int(len(b)), C.int(30000))

	select {
	case res := <-ch:
		r := res.(readResultStruct)
		// ... copy r.data into b, keep any extra bytes for the next Read
	case <-time.After(35 * time.Second):
		return 0, ErrNativeNetworkTimeout
	}
}
```

And Dart reports the result through an exported function:

```go
//export submit_read_result
func submit_read_result(req_id C.int64_t, data *C.uchar, length C.int, err_code C.int) {
	var slice []byte
	if length > 0 && data != nil {
		slice = C.GoBytes(unsafe.Pointer(data), length) // copy now: Dart frees its buffer after this returns
	}
	completeReq(int64(req_id), readResultStruct{slice, err_code})
}
```

### The Dart side

Dart registers the callbacks as listeners. Each one does its async work and
then calls the matching `submit_*` function:

```dart
_connectCb = NativeCallable<NativeConnectCallbackNative>.listener(_connectCallback);
// ... read, write, close
ReclaimBindings.instance.enableNativeNetworking(
  _connectCb!.nativeFunction, _readCb!.nativeFunction,
  _writeCb!.nativeFunction, _closeCb!.nativeFunction,
);

void _connectCallback(int reqId, int connType, Pointer<Char> urlPtr, int timeoutMs) async {
  try {
    final handle = await handler.connect(connType, urlPtr.toDartString(), timeoutMs);
    ReclaimBindings.instance.submitConnectResult(reqId, handle, NativeNetError.success, nullptr);
  } catch (e) {
    final msg = e.toString().toNativeUtf8().cast<Char>();
    ReclaimBindings.instance.submitConnectResult(reqId, nullptr, NativeNetError.connectFailed, msg);
    calloc.free(msg); // safe: Go copied it with C.GoString before returning
  }
}
```

Notice that the listener function is `async`. That's fine: Go has already
moved on and is waiting on its channel. Dart can take as long as the network
takes.

## The details that make it safe

The pattern is simple, but a few details decide whether it is reliable:

- **Buffered channel of size 1, and a non-blocking send.** If a result arrives
  after Go has timed out and stopped listening, `completeReq` drops it instead
  of blocking the Dart thread forever.
- **`defer unregisterReq(reqID)`.** Every request is removed from the map,
  whether it succeeded, failed or timed out. No slow leak.
- **A Go-side timeout a little longer than the operation's own.** A read asks
  the native side for a 30-second timeout and waits 35 seconds itself. The
  native side normally reports its own timeout first, with a proper error code.
  The Go timeout is the safety net if the Dart side never answers at all.
- **Copy at the boundary.** `C.GoBytes` and `C.GoString` copy the data into Go
  memory inside the `submit_*` call. That lets Dart free its buffers right
  after the call returns, without anyone needing to agree on lifetimes across
  the async gap.
- **Keep the callbacks alive.** A `NativeCallable` must stay open, and its isolate
  must stay running, as long as Go might call it. In our SDK the callbacks live
  in a long-lived background worker and are closed in that worker's `close()`
  (see [WorkerManager](/blog/7_flutter-background-workers-with-isolates)).

## The same idea for lazy loading of proving keys

Lazy loading followed the same shape, in reclaim-tee#8. The callback used to
return `bool` ("did the key load?"). Now it returns `void`, and the app reports
the result later through a new exported function, `MarkZKInitComplete`:

```c
// Returns nothing - initialization happens asynchronously.
// The callback MUST ensure MarkZKInitComplete is called with the result.
typedef void (*zk_init_callback_t)(unsigned char algorithm_id);
```

```go
func cZKInitCallback(algorithmID uint8) <-chan bool {
	ch := make(chan bool, 1)
	if existing, loaded := pendingInits.LoadOrStore(algorithmID, ch); loaded {
		return existing.(chan bool) // a load for this algorithm is already in progress
	}
	C.invoke_zk_init_callback(C.uchar(algorithmID))
	return ch
}

//export MarkZKInitComplete
func MarkZKInitComplete(algorithmID C.uchar, success C.bool) {
	if ch, ok := pendingInits.Load(uint8(algorithmID)); ok {
		ch.(chan bool) <- bool(success)
		// ...
	}
}
```

Here the key is the algorithm ID instead of a counter, because it really is
"the same request". If two proofs need the same key at once, `LoadOrStore`
makes sure the app is asked to load it only once.

On the Dart side, the listener runs in a background worker. It asks the main
isolate to load the key (only the main isolate can read Flutter assets), waits
for a flag in a small piece of shared memory, and then calls
`MarkZKInitComplete`. That part is covered in
[part 5](/blog/9_go-library-inside-flutter).

## A small bonus: less code

The Go repository used to carry its own Flutter example and an iOS plugin for
networking. Once the Flutter plugin owned that side, reclaim-tee#12 removed it,
for a net change of about 160 lines added and 1,900 removed. The Go library now
only defines the C API; the platform code lives in one place.

## What I'd take from this

- **If a managed runtime will implement your callbacks, design the C API as
  asynchronous from the start.** Use `void` callbacks with a request ID, plus a
  completion function. It works with Dart, and it fits Swift and Kotlin
  callbacks just as well.
- **Every wait needs a timeout**, and every registered request needs a
  guaranteed cleanup.
- **Copy data at the boundary** instead of sharing buffers across an async gap.
- **To the rest of your code, hide it all behind a normal interface.** Here,
  Go's `net.Conn`. Nothing above `DelegatedConn` knows that a read now
  round-trips through Dart and Swift.

The [last part](/blog/9_go-library-inside-flutter) puts all the pieces
together, and tells the story of an iOS crash that only happened on TestFlight.

## Thanks

Thanks to Brian Quinlan for reading this post and suggesting it open with
why anyone would connect Go and Dart.
