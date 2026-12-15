# Snag Point Vendor — Mandatory (Backend + Web Handoff)

**Date:** 15 Dec 2026
**From:** Flutter mobile
**Product rule:** every snag point must be raised against a contractor / vendor.

## Mobile (done, v1.0.3+42 onward)
- Raise Snag form: "Contractor / Vendor *" is required; submit is blocked without it. "Clear selection" removed.
- Vendor list (`GET /snag/:projectId/vendors`) is cached per project and pre-downloaded by the offline downloader, so offline raising still works.
- Payload unchanged: `vendorId` (int) + `vendorName` (snapshot) on `POST` add-item, queued offline the same way.

## Backend — needed (mobile did not touch backend)
1. `backend/src/snag/dto/snag.dto.ts` (add-item DTO, ~line 58): `vendorId` is `@IsOptional()`. Make it required (`@IsInt()` without `@IsOptional`), or reject in `snag.service.ts` add-item with a 400 `"Vendor is required for a snag point"`.
   - Validate the vendor belongs to the project (same source as `GET /snag/:projectId/vendors`).
   - Keep storing `vendorName` as the snapshot.
2. **Old app versions / offline queue:** points already queued on phones from builds ≤ 1.0.2+41 may arrive without a vendor. Options (product decision):
   - (a) Accept missing vendor only for items whose client-side created time is before the release date, or
   - (b) Reject with 400 — the mobile sync queue will mark them failed and the user must re-raise.
   Recommended: (a) for a short grace period, since rejected offline items are lost work.
3. Bulk/import or any other create path for snag items should apply the same rule.
4. Existing items with no vendor: leave as-is (no migration needed); reports should show "—".

## Web portal
- Make the vendor field required in the web Raise Snag form with the same message.

## Note
- If a project has **no vendors** configured, mobile now cannot raise snags there and tells the user to ask the admin. Ensure every snag-enabled project has its vendors / work orders set up.
