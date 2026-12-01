import React, { useState } from "react";
import { Alert, Image, Text, View } from "react-native";
import { catalogueResponseSchema, type Listing } from "@demo/contracts";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { nativeListingImages } from "./lib/images";
import { isOk, myListingsPath, oreLabel } from "./lib/account";
import { AccountGate, AccountPage, Actions, Button, Card, Copy, useAccountAction, useAccountResource } from "./screens/account-ui";

export function MyListingsScreen() {
  return <AccountGate>{userId => <AccountPage title="My listings"><MyListings key={userId} userId={userId} /></AccountPage>}</AccountGate>;
}
export function MyListings({ userId, preview = false }: { userId: string; preview?: boolean }) {
  const { revision, navigate } = useApp();
  const [offset, setOffset] = useState(0);
  const limit = preview ? 2 : 12;
  const resource = useAccountResource(userId, myListingsPath(offset, limit), raw => catalogueResponseSchema.parse(raw), revision);
  return <Card title={preview ? "My listings" : "Items you offer for rent"}>
    <Actions><Button label="Create listing" onPress={() => navigate({ name: "create" })} /><Button quiet label="Refresh listings" disabled={resource.loading} onPress={resource.refresh} /></Actions>
    {resource.loading ? <Copy>Loading your listings…</Copy> : resource.error ? <Copy error>{resource.error}</Copy> : !resource.data?.items.length ? <Copy>You have no listings yet.</Copy> : resource.data.items.map(listing => <OwnListing key={listing.id} listing={listing} userId={userId} />)}
    {resource.data && (preview ? resource.data.total > 0 && <Button quiet label={`See all my listings (${resource.data.total})`} onPress={() => navigate({ name: "my-listings" })} /> : <Actions>
      <Button quiet label="Previous" disabled={resource.loading || offset === 0} onPress={() => setOffset(Math.max(0, offset - limit))} />
      <Copy small>{resource.data.total ? `${offset + 1}–${offset + resource.data.items.length} of ${resource.data.total}` : "0 listings"}</Copy>
      <Button quiet label="Next" disabled={resource.loading || resource.data.nextOffset === null} onPress={() => resource.data?.nextOffset !== null && resource.data?.nextOffset !== undefined && setOffset(resource.data.nextOffset)} />
    </Actions>)}
  </Card>;
}
function OwnListing({ listing, userId }: { listing: Listing; userId: string }) {
  const { navigate } = useApp();
  const c = useColors();
  const action = useAccountAction(userId);
  const [photoFailed, setPhotoFailed] = useState(false);
  const photos = nativeListingImages(listing);
  const photo = photos.images[0];
  const remove = () => Alert.alert("Remove this listing?", `“${listing.title}” will leave the catalogue. Pending requests are declined and refunded (simulated). Confirmed rentals or unresolved payments may block removal.`, [
    { text: "Keep listing", style: "cancel" }, { text: "Remove listing", style: "destructive", onPress: () => { void action.run(`/listings/${listing.id}`, "DELETE", undefined, raw => { if (!isOk(raw)) throw new Error("Removal was not confirmed. Refresh to check the listing."); }); } },
  ]);
  return <View style={{ gap: 12, borderTopWidth: 1, borderColor: c.line, paddingTop: 15 }}>
    <View style={{ flexDirection: "row", gap: 14, alignItems: "center" }}>
      {photo && !photoFailed ? <Image accessibilityLabel={photo.alt} source={{ uri: photo.uri }} style={{ width: 76, height: 76, borderRadius: 16, backgroundColor: c.field }} resizeMode={photo.contain ? "contain" : "cover"} onError={() => setPhotoFailed(true)} /> : <View style={{ width: 76, height: 76, borderRadius: 16, backgroundColor: c.field, justifyContent: "center", alignItems: "center" }}><Copy small>No photo</Copy></View>}
      <View style={{ flex: 1, gap: 5 }}><Text style={{ color: c.ink, fontSize: 17, fontWeight: "600" }}>{listing.title}</Text><Copy small>{listing.city} · {oreLabel(listing.dailyPriceSek * 100)} / day</Copy>{photo && photos.illustrative && <Copy small>Illustrative photo</Copy>}</View>
    </View>
    {action.error && <Copy error>{action.error}</Copy>}
    <Actions><Button quiet label="View" onPress={() => navigate({ name: "listing", id: listing.id })} /><Button quiet label="Edit" onPress={() => navigate({ name: "create", id: listing.id })} /><Button quiet danger label={action.busy ? "Removing…" : "Remove"} disabled={action.busy} onPress={remove} /></Actions>
  </View>;
}
