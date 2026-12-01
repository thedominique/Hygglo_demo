import { redirect } from "next/navigation";

/** Favourites were retired. Old links land on the catalogue; legacy rows stay stored privately and are never shown. */
export default function FavoritesRetired(): never {
  redirect("/#catalogue");
}
