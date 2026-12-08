# QueueDay Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. Every document under `/users/{userId}`, `/users/{userId}/playlists/{playlistId}`, and `/users/{userId}/bellFolders/{folderId}` belongs strictly to a single authenticated, email-verified user (`request.auth.uid == userId` and `request.auth.token.email_verified == true`).
2. Every subcollection document under `/users/{userId}/playlists/{playlistId}` and `/users/{userId}/bellFolders/{folderId}` requires the parent `/users/{userId}` document to exist (Master Gate), must have `ownerId == request.auth.uid`, and `id` matching its document ID.
3. `ownerId` and `createdAt` are immutable after creation; `createdAt == request.time` on create and `updatedAt == request.time` on create and update.
4. No PII (`email`, `phone`, `address`) is stored in Firestore documents.
5. All string fields enforce explicit `.size()` bounds and enum/regex checks matching `firebase-blueprint.json`; all arrays enforce `.size() <= MAX` bounds and first-element type validation when non-empty.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Unauthenticated read/write**: Read `/users/userA` with `request.auth == null`.
2. **Cross-user read**: Signed-in `userB` attempts `get` on `/users/userA` or `list` on `/users/userA/playlists`.
3. **Unverified email write**: Signed-in user with `email_verified: false` attempts to create `/users/userA`.
4. **Identity spoofing**: `userA` creates `/users/userA` with `ownerId: "userB"`.
5. **Shadow / ghost field injection**: `userA` updates `/users/userA` adding `isAdmin: true`.
6. **ID poisoning**: `userA` creates `/users/userA/playlists/bad$id..with!chars` or 300-char ID.
7. **Orphan subcollection write**: `userA` creates `/users/userA/playlists/loc_1` when `/users/userA` does not exist.
8. **Immutable field tampering**: `userA` updates `/users/userA` changing `createdAt` or `ownerId`.
9. **Client timestamp spoofing**: `userA` creates `/users/userA/playlists/loc_1` with a hardcoded past Date instead of `request.time`.
10. **Array type poisoning**: `userA` sets `pinnedPlaylistIds: [12345]` (non-string first element).
11. **Oversized payload / Denial of Wallet**: `userA` sets `items` with > 500 elements or `title` > 160 chars.
12. **Invalid enum injection**: `userA` sets `storageMode: "admin_override"` or `storageSource: "external"`.
