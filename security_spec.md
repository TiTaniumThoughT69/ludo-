# Security Specification — Nickname-Only 3-Member Group Channels

## Data Invariants
1. **No Root Enumeration (`/channels`)**: `allow list: if false;` prevents anyone from browsing or discovering channel codes. Access requires knowing the exact `channelCode`.
2. **3-Member Group Capacity (`/channels/{channelCode}`)**: `memberIds` is strictly bounded to `<= 3`. Joining is only allowed if `existing().memberIds.size() < 3` and adds exactly 1 valid member ID.
3. **Master Gate on Members, Messages & Media**: Creating messages or media requires `incoming().senderId` to already be in `get(/databases/$(database)/documents/channels/$(channelCode)).data.memberIds`. Creating a member document requires `getAfter(...)` membership on the parent channel.
4. **Immutable Audit Fields & Strict Keys**: Every collection enforces `keys().hasAll(...)` + `keys().hasOnly(...)` on create, `affectedKeys().hasOnly(...)` on update, immutable `createdAt`/`channelCode`/`senderId`, and server `request.time` timestamps.
5. **Path & Value Poisoning Prevention**: Every path ID matches `^[a-zA-Z0-9_\\-]+$` or `^[A-Z0-9_\\-]+$` with explicit `.size()` caps on every string and array.

## Adversarial Test Cases ("Dirty Dozen")
1. Attempting `list` on `/channels` -> `PERMISSION_DENIED`
2. Creating `/channels/STAR24` with 4 `memberIds` -> `PERMISSION_DENIED`
3. Creating `/channels/STAR24` with an extra shadow field `isAdmin: true` -> `PERMISSION_DENIED`
4. Updating `/channels/STAR24` to join when `memberIds.size() == 3` -> `PERMISSION_DENIED`
5. Mutating `createdBy` or `channelCode` on `/channels/STAR24` -> `PERMISSION_DENIED`
6. Creating a message in `/channels/STAR24/messages` when `senderId` is NOT in `memberIds` -> `PERMISSION_DENIED`
7. Creating a message with oversized >4000-char `text` -> `PERMISSION_DENIED`
8. Updating a message's `text` or `senderId` instead of `seenBy` -> `PERMISSION_DENIED`
9. Writing a client-forged `createdAt` timestamp instead of `request.time` -> `PERMISSION_DENIED`
10. Creating a media chunk larger than 750,000 chars or index >= 30 -> `PERMISSION_DENIED`
11. Creating a member document whose `id` does not match `memberId` path -> `PERMISSION_DENIED`
12. Path ID poisoning with >128-char IDs or invalid characters -> `PERMISSION_DENIED`
13. Attempting `list` on `/ludoRooms` -> `PERMISSION_DENIED`
14. Creating `/ludoRooms/GAME1` with 5 players or extra shadow field -> `PERMISSION_DENIED`
15. Updating `/ludoRooms/GAME1` board state after `phase == 'gameover'` without explicit rematch reset -> `PERMISSION_DENIED`

