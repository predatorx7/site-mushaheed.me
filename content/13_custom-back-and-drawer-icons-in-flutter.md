---
title: "One theme for every back, close and drawer icon in Flutter: ActionIconTheme"
publish_date: 2026-12-10T09:00:00
summary: "A little-known Flutter theme that changes the back, close and drawer icons across your whole app in one place. The problem that made me add it to the Flutter framework, how to use it today, and how other contributors have built on it since."
tags: ["flutter", "open-source", "material", "theming", "dart"]
---

**In short**

- **Problem:** Changing the back or drawer icon across a Flutter app meant
  building custom app bars, or filling the `AppBar` slots by hand on every page.
- **Approach:** `ThemeData.actionIconTheme`, which I added to Flutter in 2023:
  set each icon once, and every standard button picks it up.
- **Lesson:** If you keep writing the same workaround, the fix may belong in the
  framework, and you can be the one to send it.

---

I contributed this feature to Flutter in early 2023, and I've wanted to write
about it ever since. Work kept me busy, and the post kept slipping. It's
overdue, and it's still useful: in my experience, few Flutter developers know
this theme exists.

## The problem I kept running into

Most apps I worked on had a designer who wanted their own back arrow: a rounded
chevron, a thinner line, or an icon from the brand's icon set. Sometimes the
menu icon for the drawer had to change too.

Flutter adds these buttons for you. Push a new screen, and `AppBar` shows a back
arrow. Add a `Drawer`, and it shows a menu icon. But there was no way to change
which icon those buttons used. Colours, sizes and fonts could be themed; the
icons couldn't.

So on project after project, I ended up with one of two workarounds.

**A custom app bar**, wrapping or re-creating `AppBar` just to change one icon.
Then every screen had to use it, and it had to keep up with `AppBar`'s features
as Flutter added them.

**Or filling the slots by hand** on most pages, re-creating what Flutter did
automatically:

```dart
AppBar(
  leading: Navigator.canPop(context)
      ? IconButton(
          icon: const Icon(MyIcons.back),
          tooltip: MaterialLocalizations.of(context).backButtonTooltip,
          onPressed: () => Navigator.maybePop(context),
        )
      : null,
  actions: [
    // The end drawer's button, re-created too. It needs a Builder to find
    // the Scaffold below this AppBar.
    Builder(
      builder: (context) => IconButton(
        icon: const Icon(MyIcons.menu),
        tooltip: MaterialLocalizations.of(context).openAppDrawerTooltip,
        onPressed: () => Scaffold.of(context).openEndDrawer(),
      ),
    ),
  ],
)
```

It's awkward code for something so small. It's easy to get subtly wrong (forget
the tooltip, or show a back button where there's nothing to go back to). And it
had to be repeated on every new screen, by everyone on the team.

Part of the reason was in the framework itself. `AppBar` built its menu buttons
inline as `IconButton(icon: Icon(Icons.menu), ...)`. There wasn't even a
`DrawerButton` widget to reuse.

## Asking for it, then building it

In December 2022 I opened an issue asking for a way to set these icons
([#117578](https://github.com/flutter/flutter/issues/117578)). Hans Muller from
the Flutter team replied that it sounded reasonable, and that if I sent a pull
request, they'd review it. So I did:
[#118229](https://github.com/flutter/flutter/pull/118229).

It started as `ActionButtonIconsData` and changed shape during review. It became
`ActionIconTheme`, consistent with how Flutter's other themes are named and
built. It was merged in February 2023 and shipped in **Flutter 3.10** in May
2023. It's listed in the
[Flutter 3.10 release notes](https://docs.flutter.dev/release/release-notes/release-notes-3.10.0),
which also welcomed me as a new contributor to the framework. A few months
later, a small follow-up fix I made to `ActionIconTheme`
([#126763](https://github.com/flutter/flutter/pull/126763), reviewed by Hans
Muller and Taha Tesser) was featured in the Flutter framework team's
[Notable Commits](https://github.com/flutter/flutter/issues/121415#issuecomment-1452562375)
for May 2023.

I'm grateful to **Hans Muller**, who reviewed the pull request and helped shape
the API through several rounds of feedback, and to **Casey Hillers**, who merged
it. Reviewing a first-time framework contribution takes real time, and they gave
it generously.

## How to use it

Set a builder for each icon you want to change:

```dart
MaterialApp(
  theme: ThemeData(
    actionIconTheme: ActionIconThemeData(
      backButtonIconBuilder: (context) => const Icon(Icons.arrow_back_ios_new_rounded),
      closeButtonIconBuilder: (context) => const Icon(Icons.cancel_outlined),
      drawerButtonIconBuilder: (context) => const Icon(Icons.segment),
      endDrawerButtonIconBuilder: (context) => const Icon(Icons.more_horiz),
    ),
  ),
  home: const HomePage(),
);
```

That's all. Every automatic back, close and drawer button in the app now uses
these icons, and so does every `BackButton()`, `CloseButton()`, `DrawerButton()`
and `EndDrawerButton()` you create yourself. Each button keeps its normal
behaviour, tooltip and accessibility; only the icon changes. The awkward
`leading:` code above can simply be deleted.

Like other Flutter themes, it can also apply to just one part of the app. Wrap a
subtree in an `ActionIconTheme` widget, and only the buttons inside it change:

```dart
ActionIconTheme(
  data: ActionIconThemeData(
    backButtonIconBuilder: (context) => const Icon(Icons.close),
  ),
  child: const CheckoutFlow(), // back buttons here show a close icon
);
```

### Why builders and not icons

Each option is a `WidgetBuilder`, not an `IconData`. Designers don't always pick
an icon from a font: the back button might be an SVG, an animated widget, or
something that depends on the screen it's on. A builder gets a `BuildContext`
and can return any widget.

One thing to know: Flutter uses your widget exactly as you return it. Give your
icon a `semanticLabel` if it needs one, as the
[official example](https://api.flutter.dev/flutter/material/ActionIconTheme-class.html)
does with `MaterialLocalizations`.

### What else the pull request added

To make the theme work everywhere, the pull request also:

- **Added `DrawerButton` and `EndDrawerButton` widgets.** `AppBar` uses them now,
  and you can use them anywhere: each opens the nearest `Scaffold`'s drawer and
  follows your theme.
- **Moved the four action buttons onto one shared base**, so each button only
  says which icon it uses and which builder overrides it.
- **Added a `style` parameter to every action button**, so its size and colours
  can be set with a normal `ButtonStyle`.
- **Fixed the back icon on the web**
  ([#107646](https://github.com/flutter/flutter/issues/107646)): it now always
  uses `Icons.arrow_back`, whatever device the browser runs on.

## How it has evolved since

Other contributors have built on these buttons since 2023, so here's what's
current. Thanks to all of them:

| Flutter | Change | By |
|---|---|---|
| 3.19 | The default iOS back icon became `Icons.arrow_back_ios_new_rounded`, closer to the native iOS chevron ([#134754](https://github.com/flutter/flutter/pull/134754)) | Mitchell Goodwin |
| 3.22 | `DrawerButton` and `EndDrawerButton` gained a `color` parameter ([#141159](https://github.com/flutter/flutter/pull/141159)) | Sulav Parajuli |
| 3.27 | New test finders, `find.backButton()` and `find.closeButton()` ([#149349](https://github.com/flutter/flutter/pull/149349)) | Greg Spencer |
| 3.27 | The shared base now extends `IconButton`, fixing how these buttons look as `AppBar.leading` in Material 3 ([#154512](https://github.com/flutter/flutter/pull/154512)) | Taha Tesser |

As of Flutter 3.50, the `ActionIconTheme` API itself is unchanged from 3.10, so
the code in this post works on any version since then. Two things worth knowing:

- **Update your tests.** Once your back button can be any widget,
  `find.byIcon(Icons.arrow_back)` stops being reliable. `find.backButton()`
  finds the standard button whatever its icon looks like:

  ```dart
  await tester.tap(find.backButton());
  await tester.pumpAndSettle();
  ```

- **It's a Material theme.** It applies to Material's `AppBar` and buttons.
  Cupertino widgets such as `CupertinoNavigationBar` draw their own back chevron
  and don't read it.

## When to use it

- **Your design uses a custom back, close or menu icon.** Set it once in
  `ThemeData`, and delete the `leading:` overrides and custom app bars.
- **One flow needs a different icon**, such as a close icon instead of a back
  arrow in a checkout flow. Wrap that flow in an `ActionIconTheme`.
- **You need a menu button outside an `AppBar`.** Use `DrawerButton()`.

## What I'd take from this

- **Notice the workaround you keep writing.** I wrote that `leading:` code on
  project after project before I realised the fix belonged in Flutter itself.
- **Open an issue first.** A short proposal, and a maintainer saying "send a PR,
  we'll review it", made the contribution far easier than surprising the team
  with a large change.
- **Fix the structure, not just the symptom.** The theme was a few lines. Making
  it work everywhere meant giving the drawer buttons real widgets and a shared
  base, which is also what later contributors built on.

If your Flutter app has custom back arrows on every screen, try replacing them
with one `actionIconTheme`. The
[API docs](https://api.flutter.dev/flutter/material/ActionIconTheme-class.html)
have a complete, runnable example.
