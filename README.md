# Notes

A notebook that runs in the browser: [harsh.bet/notes](https://harsh.bet/notes/).

- Plain or rich text, with headings, checklists, tables, links, colors and pictures
- Folders, labels, pinned notes, and search across all of them
- Trash with undo
- Light and dark themes
- Works on phones and laptops

## Where notes are kept

Anyone can press **Start writing**. Their notes are stored in that browser (IndexedDB, `src/localNotes.ts`) and never leave it. The menu can download all of them as one JSON file and restore that file in another browser. Restoring skips notes that were edited after the backup was made.

The site owner can sign in with Google to sync notes between devices through Firestore (`src/useNotesSync.ts`). Signing in needs an active `owner_vault_members/{uid}` record, and other accounts are refused. In the account, Trash and folders can't be deleted for good.

Both paths go through the same checks in `src/noteInput.ts`. Each save names the revision it started from, so two tabs or two devices can't silently overwrite each other: the second one is asked which version to keep.

One note can hold about 850 KB because a Firestore document stops at 1 MiB. Pictures are compressed and stored inside the note.

## Firebase setup

The owner's sync uses the shared `pickledgerpro` project. In Firebase Authentication:

1. Enable Google as a sign-in provider.
2. Add `harsh.bet` to **Authentication → Settings → Authorized domains**. Add any separate preview hostname only when it is intentionally used for sign-in.
3. Confirm Google sign-in is enabled and the Pages domains are authorized.

The Firebase web configuration is public client configuration, not an authorization boundary. UID isolation lives in `firestore.rules`. Because deploying Firestore rules replaces the project's entire ruleset, this file contains the complete shared private-app policy before the final deny-all.

Deploy the combined rules intentionally:

```sh
firebase deploy --only firestore:rules --project pickledgerpro
```

Run the security suite against the local emulator after any rules change:

```sh
npm run test:rules
```

Rule tests require Java 21+ and Firebase CLI `15.14.0`. The Pages workflow installs that pinned CLI version before running the emulator suite.

Before a shared Firebase rules release, run `npm run check:rules-parity` from this workspace. It verifies the reviewed rules hash even in a one-repository CI checkout and, when the sibling repositories are present, requires the Gym, Daymark, Fare, Slate, Research, Degree, Recipes, Radar, and Goals copies to be byte-identical.

## Development and Pages

```sh
npm ci
npm test
npm run typecheck
npm run build
```

Vite's public base is `/notes/`. The Pages workflow runs tests, typechecking, and the production build, validates `/notes/` asset and metadata paths, confirms no repository-level `CNAME` is present, and publishes only `dist`.
